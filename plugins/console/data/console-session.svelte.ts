import type { PluginApi } from '../../../plugin-sdk/src/types';

import { attachHints, dropHints } from '../../shared/gcode-hints/gcode-hints-store.svelte.ts';
import {
  matchKlipperError,
  type KlipperErrorHintId,
} from '../../shared/klipper-errors/catalog.ts';

import { isPrintActive } from '../lib/print-safety';

/**
 * Console log = Moonraker `server.gcode_store` (single source of truth,
 * same on every device).
 * Live updates: notify_gcode_response / own sends trigger a debounced
 * refetch; a slow poll covers silent commands from other clients.
 *
 * Per-printer subscriptions with keep-alive: подписки и poll живут для всех
 * принтеров, не только активного. При переключении принтеров state мгновенно
 * доступен (без loading). Жизненный цикл — по счётчику потребителей: пока смонтирована
 * хотя бы одна поверхность консоли (страница / виджет), подписки живы; когда не осталось
 * ни одной — всё отключается (иначе poll 500 строк каждые 2 с шёл бы вечно),
 * накопленные строки остаются до удаления принтера.
 */

export type ConsoleLineKind = 'sent' | 'response' | 'system';

export interface ConsoleLine {
  id: string;
  kind: ConsoleLineKind;
  text: string;
  time: string;
  /** Present only for recognised Klipper response errors, never for commands typed by the user. */
  klipperErrorHintId?: KlipperErrorHintId;
}

interface GcodeStoreEntry {
  message?: string;
  time?: number;
  type?: string; // 'command' | 'response'
}

const STORE_COUNT = 500;
const POLL_MS = 2_000;
const REFRESH_DEBOUNCE_MS = 300;

let storeLinesByPrinter = $state<Record<string, ConsoleLine[]>>({});
let connectedByPrinter = $state<Record<string, boolean>>({});
let pausedByPrinter = $state<Record<string, boolean>>({});
let printStateByPrinter = $state<Record<string, string>>({});

// Newest entry time seen in the last successful gcode_store fetch (server clock).
const lastStoreMaxTimeByPrinter = new Map<string, number>();
// Cutoff set by Clear: refetches hide everything at or before it. Server times are used
// (not Date.now()) so client/host clock skew cannot resurrect or swallow lines.
const clearedAtByPrinter = new Map<string, number>();

/** Защита от гонки ответов: применяется только самый свежий запрос store. */
const loadSeq = new Map<string, number>();

let noteId = 0;

// Per-printer subscriptions (вместо одного dataUnsubs)
const dataUnsubsByPrinter = new Map<string, Array<() => void>>();
const pollTimersByPrinter = new Map<string, ReturnType<typeof setInterval>>();
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

let printersUnsub: (() => void) | null = null;
let consumers = 0;

function now(): string {
  return new Date().toLocaleTimeString(undefined, { hour12: false });
}

// ------------------------------------------------------------------
// Public API
// ------------------------------------------------------------------

export function getLines(printerId: string): ConsoleLine[] {
  return [...(storeLinesByPrinter[printerId] ?? [])];
}

export function isConnected(printerId: string): boolean {
  return connectedByPrinter[printerId] ?? false;
}

/** Идёт ли на принтере печать (или пауза) — для подтверждения перезапуска. */
export function isPrinting(printerId: string): boolean {
  return isPrintActive(printStateByPrinter[printerId]);
}

/**
 * Clears the local view and pauses auto-refresh until new activity.
 * The pause only saves poll traffic; the actual hiding is done by a cutoff on
 * server-side entry times, so the next command/response refetch shows only
 * lines newer than the clear instead of resurrecting the whole store.
 * The cutoff is persisted in the printer's settings, so the clear survives a
 * page reload and applies on every device (the store itself is server-side
 * and cannot be deleted — Moonraker has no such API). "Refresh" resets it.
 */
export function clearLines(api: PluginApi, printerId: string): void {
  loadSeq.set(printerId, (loadSeq.get(printerId) ?? 0) + 1); // ответ запроса «в полёте» устарел
  // Fallback to the client clock only when nothing was ever fetched; that race is
  // already covered by the loadSeq bump above.
  const cutoff = lastStoreMaxTimeByPrinter.get(printerId) ?? Date.now() / 1000;
  clearedAtByPrinter.set(printerId, cutoff);
  api.settingsFor(printerId).set('consoleClearedAt', cutoff);
  storeLinesByPrinter[printerId] = [];
  pausedByPrinter[printerId] = true;
}

/**
 * Принудительно перечитать store (снимает паузу после «Очистить»).
 * Also resets the clear cutoff, so the full store history becomes visible again.
 */
export function refreshNow(api: PluginApi, printerId: string): Promise<void> {
  pausedByPrinter[printerId] = false;
  if (clearedAtByPrinter.has(printerId)) {
    clearedAtByPrinter.delete(printerId);
    api.settingsFor(printerId).set('consoleClearedAt', null);
  }
  return refreshFromStore(api, printerId, true);
}

export async function sendCommand(
  api: PluginApi,
  printerId: string,
  script: string,
): Promise<void> {
  pausedByPrinter[printerId] = false;
  try {
    await api.moonrakerFor(printerId).request('printer.gcode.script', { script });
    scheduleRefresh(api, printerId);
  } catch (e) {
    // ошибка уже залогирована центром уведомлений
  }
}

/**
 * Подключает подписки ко ВСЕМ принтерам (per-printer keep-alive). Вызывается каждой
 * смонтированной поверхностью консоли; возвращает функцию отключения (вызвать в
 * onDestroy). Подписки создаются при первом потребителе и снимаются при последнем.
 */
export function attach(api: PluginApi): () => void {
  consumers++;
  start(api);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    consumers = Math.max(0, consumers - 1);
    if (consumers === 0) stop();
  };
}

function stop(): void {
  printersUnsub?.();
  printersUnsub = null;
  for (const pid of Array.from(dataUnsubsByPrinter.keys())) unsubscribePrinter(pid);
}

function start(api: PluginApi): void {
  if (printersUnsub) return; // already attached

  printersUnsub = api.onPrintersChange((printers) => {
    const alive = new Set(printers.map((p) => p.id));

    // Unsubscribe removed printers (+ drop their state)
    for (const pid of Array.from(dataUnsubsByPrinter.keys())) {
      if (!alive.has(pid)) {
        unsubscribePrinter(pid);
        dropPrinterState(pid);
      }
    }

    // Subscribe new printers
    for (const p of printers) {
      if (!dataUnsubsByPrinter.has(p.id)) {
        subscribeForPrinter(api, p.id);
      }
    }
  });

  // Initial subscribe for all existing printers
  for (const p of api.printers) {
    subscribeForPrinter(api, p.id);
  }
}

// ------------------------------------------------------------------
// Store sync
// ------------------------------------------------------------------

function scheduleRefresh(api: PluginApi, printerId: string): void {
  if (pausedByPrinter[printerId]) return;

  const existing = refreshTimers.get(printerId);
  if (existing) clearTimeout(existing);

  refreshTimers.set(
    printerId,
    setTimeout(() => {
      refreshTimers.delete(printerId);
      void refreshFromStore(api, printerId);
    }, REFRESH_DEBOUNCE_MS),
  );
}

async function refreshFromStore(api: PluginApi, printerId: string, manual = false): Promise<void> {
  const seq = (loadSeq.get(printerId) ?? 0) + 1;
  loadSeq.set(printerId, seq);
  try {
    const res = await api
      .moonrakerFor(printerId)
      .request<GcodeStoreEntry[] | { gcode_store?: GcodeStoreEntry[] }>('server.gcode_store', { count: STORE_COUNT });
    // за время запроса пришёл более свежий (или «Очистить») — этот ответ устарел
    if (loadSeq.get(printerId) !== seq) return;
    const entries: GcodeStoreEntry[] = Array.isArray(res) ? res : (res?.gcode_store ?? []);
    let maxTime = lastStoreMaxTimeByPrinter.get(printerId) ?? 0;
    for (const e of entries) {
      if (e && typeof e.time === 'number' && e.time > maxTime) maxTime = e.time;
    }
    lastStoreMaxTimeByPrinter.set(printerId, maxTime);
    // After Clear only entries newer than the cutoff are shown; without a cutoff the
    // store is taken as-is (no `> 0` filter, which would drop entries missing `time`).
    const cutoff = clearedAtByPrinter.get(printerId);
    const visible = cutoff == null ? entries : entries.filter((e) => (e?.time ?? 0) > cutoff);
    storeLinesByPrinter[printerId] = mapEntries(visible);
  } catch (error) {
    // Background reads retry on reconnect. An explicit refresh reports its failure to the caller.
    if (manual) throw error;
  }
}

function formatStoreTime(t?: number): string {
  if (typeof t !== 'number' || !Number.isFinite(t)) return '';
  return new Date(t * 1000).toLocaleTimeString(undefined, { hour12: false });
}

function mapEntries(entries: GcodeStoreEntry[]): ConsoleLine[] {
  const sorted = [...entries].sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  const lines: ConsoleLine[] = [];

  const seen = new Map<string, number>();

  for (const e of sorted) {
    if (!e || typeof e.message !== 'string') continue;
    const time = (e.time ?? 0).toFixed(3);
    const key = `${time}|${e.message}`;
    const dupIdx = seen.get(key) ?? 0;
    seen.set(key, dupIdx + 1);

    const kind: ConsoleLineKind = e.type === 'command' ? 'sent' : 'response';
    const hintId = kind === 'response' ? matchKlipperError(e.message) : null;
    lines.push({
      id: `${key}|${dupIdx}`,
      kind,
      text: e.message,
      time: formatStoreTime(e.time),
      ...(hintId ? { klipperErrorHintId: hintId } : {}),
    });
  }

  return lines;
}

// ------------------------------------------------------------------
// Subscriptions (per-printer)
// ------------------------------------------------------------------

function subscribeForPrinter(api: PluginApi, printerId: string): void {
  // Unsubscribe if already subscribed (shouldn't happen, but safety)
  unsubscribePrinter(printerId);
  pausedByPrinter[printerId] = false;

  const unsubs: Array<() => void> = [];

  ensureHistoryLoaded(api, printerId);
  ensurePrefsLoaded(api, printerId);
  ensureClearedAtLoaded(api, printerId);

  let h;
  try {
    h = api.moonrakerFor(printerId);
  } catch {
    return;
  }

  connectedByPrinter[printerId] = h.readyState === 'open';

  // History and prefs live in the settings of EACH printer. A settingsFor(printerId)
  // subscription stays bound to its target, so it also catches Moonraker DB sync for that
  // printer and sync-mode changes, which notify every namespace.
  unsubs.push(api.settingsFor(printerId).onChange(() => reloadPrinterSettings(api, printerId)));

  // Подсказки команд и макросов — общий модуль shared/gcode-hints (help, макросы, G-Codes.md).
  unsubs.push(attachHints(api, printerId));

  // Статус соединения — только в бейдж, не в лог.
  unsubs.push(
    h.onConnectionStatusChange((s) => {
      connectedByPrinter[printerId] = s === 'open';
    }),
  );

  unsubs.push(
    h.onReady(() => {
      pausedByPrinter[printerId] = false;
      void refreshFromStore(api, printerId);
    }),
  );

  // Любой gcode-ответ (в т.ч. на команды с других клиентов) → рефетч store.
  unsubs.push(
    h.onNotify('notify_gcode_response', () => {
      pausedByPrinter[printerId] = false;
      scheduleRefresh(api, printerId);
    }),
  );

  // Состояние печати — для подтверждения RESTART / FIRMWARE_RESTART при вводе.
  unsubs.push(
    h.subscribe(
      { print_stats: ['state'] },
      (delta: any) => {
        const st = delta?.print_stats?.state;
        if (typeof st === 'string') printStateByPrinter[printerId] = st;
      },
      { immediate: true },
    ),
  );

  // Страховка: «молчаливые» команды с других клиентов. Скрытая вкладка не опрашивается.
  const poll = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!pausedByPrinter[printerId]) void refreshFromStore(api, printerId);
  }, POLL_MS);
  pollTimersByPrinter.set(printerId, poll);

  unsubs.push(() => {
    clearInterval(poll);
    pollTimersByPrinter.delete(printerId);
  });

  // Первичный seed (если сокет уже открыт; иначе дождёмся onReady).
  void refreshFromStore(api, printerId);

  dataUnsubsByPrinter.set(printerId, unsubs);
}

function unsubscribePrinter(printerId: string): void {
  const unsubs = dataUnsubsByPrinter.get(printerId);
  if (unsubs) {
    for (const u of unsubs) u();
    dataUnsubsByPrinter.delete(printerId);
  }

  const poll = pollTimersByPrinter.get(printerId);
  if (poll) {
    clearInterval(poll);
    pollTimersByPrinter.delete(printerId);
  }

  const refresh = refreshTimers.get(printerId);
  if (refresh) {
    clearTimeout(refresh);
    refreshTimers.delete(printerId);
  }

  // накопленные строки остаются (keep-alive); полная очистка — dropPrinterState
}

/** Принтер удалён из реестра: забыть всё, что о нём накоплено. */
function dropPrinterState(printerId: string): void {
  delete storeLinesByPrinter[printerId];
  delete connectedByPrinter[printerId];
  delete pausedByPrinter[printerId];
  delete printStateByPrinter[printerId];
  loadSeq.delete(printerId);
  lastStoreMaxTimeByPrinter.delete(printerId);
  clearedAtByPrinter.delete(printerId);
  dropHints(printerId);
}

// ------------------------------------------------------------------
// Persisted clear cutoff (survives reload, syncs across devices via settings)
// ------------------------------------------------------------------

const clearedAtLoaded = new Set<string>();

/** Reads a persisted cutoff value; returns undefined for anything that is not a finite number. */
function sanitizeClearedAt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function ensureClearedAtLoaded(api: PluginApi, printerId: string): void {
  if (clearedAtLoaded.has(printerId)) return;
  clearedAtLoaded.add(printerId);

  const stored = sanitizeClearedAt(api.settingsFor(printerId).get('consoleClearedAt'));
  if (stored !== undefined) clearedAtByPrinter.set(printerId, stored);
}

// ------------------------------------------------------------------
// Shared input history (подсказки команд — в shared/gcode-hints)
// ------------------------------------------------------------------

let historyByPrinter = $state<Record<string, string[]>>({});
const historyLoaded = new Set<string>();

export function getHistory(printerId: string): string[] {
  return historyByPrinter[printerId] ?? [];
}

export function pushHistory(
  api: PluginApi,
  printerId: string,
  script: string,
): void {
  ensureHistoryLoaded(api, printerId);

  const arr = historyByPrinter[printerId] ?? [];
  const next = arr[arr.length - 1] === script ? arr : [...arr.slice(-49), script];

  historyByPrinter[printerId] = next;
  api.settingsFor(printerId).set('history', next);
}

function ensureHistoryLoaded(api: PluginApi, printerId: string): void {
  if (historyLoaded.has(printerId)) return;
  historyLoaded.add(printerId);

  const stored = api.settingsFor(printerId).get<string[]>('history');
  if (Array.isArray(stored)) {
    historyByPrinter[printerId] = stored.filter((s) => typeof s === 'string');
  }
}

/** Re-reads one printer's history and prefs after its stored settings changed under us. */
function reloadPrinterSettings(api: PluginApi, printerId: string): void {
  let settings;
  try {
    settings = api.settingsFor(printerId);
  } catch {
    return; // the printer was removed between the notification and now
  }

  const history = settings.get<string[]>('history');
  historyByPrinter[printerId] = Array.isArray(history)
    ? history.filter((s) => typeof s === 'string')
    : [];
  historyLoaded.add(printerId);

  // A clear (or its reset via Refresh) done on another device arrives through settings sync.
  const clearedAt = sanitizeClearedAt(settings.get('consoleClearedAt'));
  if (clearedAt === undefined) clearedAtByPrinter.delete(printerId);
  else clearedAtByPrinter.set(printerId, clearedAt);
  clearedAtLoaded.add(printerId);

  prefsByPrinter[printerId] = sanitizePrefs(settings.get<Partial<ConsolePrefs>>('consolePrefs'));
  prefsLoaded.add(printerId);
}

// ------------------------------------------------------------------
// Console UI prefs (reverse / autoscroll / filters)
// ------------------------------------------------------------------
export interface ConsolePrefs {
  reverse: boolean;
  autoscroll: boolean;
  filtersEnabled: boolean;
  filters: string[]; // источники регулярок; view-level, store не трогаем
}

const DEFAULT_PREFS: ConsolePrefs = {
  reverse: false,
  autoscroll: true,
  filtersEnabled: true,
  filters: [],
};

let prefsByPrinter = $state<Record<string, ConsolePrefs>>({});
const prefsLoaded = new Set<string>();

/** Пресет: статусные строки температур Klipper (`B:… T0:… T1:…`). */
export const TEMP_FILTER_PRESET = '^\\s*(B|T\\d*):\\d';

function sanitizePrefs(p: Partial<ConsolePrefs> | null | undefined): ConsolePrefs {
  return {
    reverse: typeof p?.reverse === 'boolean' ? p.reverse : DEFAULT_PREFS.reverse,
    autoscroll: typeof p?.autoscroll === 'boolean' ? p.autoscroll : DEFAULT_PREFS.autoscroll,
    filtersEnabled:
      typeof p?.filtersEnabled === 'boolean' ? p.filtersEnabled : DEFAULT_PREFS.filtersEnabled,
    filters: Array.isArray(p?.filters)
      ? p.filters.filter((s): s is string => typeof s === 'string')
      : DEFAULT_PREFS.filters,
  };
}

export function getPrefs(printerId: string): ConsolePrefs {
  return prefsByPrinter[printerId] ?? DEFAULT_PREFS;
}

export function setPrefs(
  api: PluginApi,
  printerId: string,
  patch: Partial<ConsolePrefs>,
): void {
  const next = { ...getPrefs(printerId), ...patch };
  prefsByPrinter[printerId] = next;
  api.settingsFor(printerId).set('consolePrefs', next);
}

function ensurePrefsLoaded(api: PluginApi, printerId: string): void {
  if (prefsLoaded.has(printerId)) return;
  prefsLoaded.add(printerId);

  prefsByPrinter[printerId] = sanitizePrefs(
    api.settingsFor(printerId).get<Partial<ConsolePrefs>>('consolePrefs'),
  );
}

// ------------------------------------------------------------------
// Regex filters (view-level)
// ------------------------------------------------------------------

export interface FilterEntry {
  source: string;
  re: RegExp | null; // null = невалидный паттерн: помечаем в UI, не фильтруем
}

let filterCacheKey: string | null = null;
let filterCache: FilterEntry[] = [];

export function compileFilters(sources: string[]): FilterEntry[] {
  const key = sources.join('\u0000');
  if (key === filterCacheKey) return filterCache;
  filterCacheKey = key;
  filterCache = sources.map((source) => {
    try {
      return { source, re: new RegExp(source) };
    } catch {
      return { source, re: null };
    }
  });
  return filterCache;
}

export function applyFilters(lines: ConsoleLine[], entries: FilterEntry[]): ConsoleLine[] {
  const active = entries.filter((e): e is FilterEntry & { re: RegExp } => e.re !== null);
  if (active.length === 0) return lines;
  return lines.filter((line) => !active.some((e) => e.re.test(line.text)));
}

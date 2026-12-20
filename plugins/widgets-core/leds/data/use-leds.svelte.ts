import { onDestroy } from 'svelte';

import type { PluginApi, PluginSettingsApi, MoonrakerProxyHandle } from '../../../../plugin-sdk/src/types';
import {
  createCoreKeeper,
  createDelegateStore,
} from '../../../shared/core-keeper/core-keeper';
import {
  OFF,
  buildSetLed,
  buildSetLedPixels,
  buildSetTemplate,
  isLit,
  parseColorData,
  parseLedItems,
  parseTemplates,
  type LedItem,
  type LedTemplate,
  type Rgbw,
} from '../lib/led-data';

const HIDDEN_KEY = 'leds.hiddenTemplates';

/** Printer operations accepted by the LED Action adapter. */
export type LedPrinterOperation = 'toggle' | 'toggle-selection' | 'set-color' | 'set-template' | 'hide-template';

// ------------------------------------------------------------------
// Module-level кэш метаданных (items + templates) per-printer.
// Инвалидация по notify_klippy_ready / notify_config_changed.
// ------------------------------------------------------------------
interface MetaCacheEntry {
  items: LedItem[];
  templates: LedTemplate[];
}
const metaCache = new Map<string, MetaCacheEntry>();

function createLedsCore(api: PluginApi, printerId: string) {
  let items = $state<LedItem[]>([]);
  let templates = $state<LedTemplate[]>([]);
  let colors = $state<Record<string, Rgbw[]>>({});
  /**
   * Шаблоны, назначенные ИЗ ЭТОГО UI: ledId → имя шаблона на пиксель.
   * Klipper не отдаёт активный шаблон в статусе, поэтому это лишь память
   * сессии: назначения из макросов здесь не видны, F5 её сбрасывает.
   */
  let assigned = $state<Record<string, Array<string | null>>>({});
  let hidden = $state<string[]>([]);
  /** последний «включённый» цвет — для переключателя вкл/выкл */
  const lastOn = new Map<string, Rgbw>();
  /** Keep each lit pixel's color so the chip can restore a mixed chain. */
  const lastOnPixels = new Map<string, Array<Rgbw | null>>();

  let generation = 0;
  let unsubMeta: (() => void) | null = null;
  const unsubs: Array<() => void> = [];

  function safeHandle(): MoonrakerProxyHandle | null {
    try {
      return api.moonrakerFor(printerId);
    } catch {
      return null;
    }
  }

  /** Return the guarded request so the Action host can report and reserve failures. */
  async function script(cmd: string, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    await api.moonrakerFor(printerId).request('printer.gcode.script', { script: cmd });
    return !signal?.aborted;
  }

  function applyDelta(d: any): void {
    if (!d) return;
    let changed = false;
    const next = { ...colors };
    for (const it of items) {
      const raw = d[it.id]?.color_data;
      if (raw === undefined) continue;
      const px = parseColorData(raw, it.count);
      next[it.id] = px;
      const on = px.find(isLit);
      if (on) lastOn.set(it.id, on);
      const remembered = [...(lastOnPixels.get(it.id) ?? Array<Rgbw | null>(it.count).fill(null))];
      px.forEach((color, index) => { if (isLit(color)) remembered[index] = color; });
      lastOnPixels.set(it.id, remembered);
      changed = true;
    }
    if (changed) colors = next;
  }

  async function loadMeta(gen: number): Promise<void> {
    const h = safeHandle();
    if (!h) return;

    const cached = metaCache.get(printerId);
    if (cached) {
      items = cached.items;
      templates = cached.templates;
    } else {
      const [list, cfgRes] = await Promise.all([
        h.request<any>('printer.objects.list').catch(() => null),
        h.request<any>('printer.objects.query', { objects: { configfile: ['settings'] } }).catch(() => null),
      ]);
      if (gen !== generation || !list) return;

      const settings = (cfgRes?.status?.configfile?.settings ?? {}) as Record<string, any>;
      items = parseLedItems(list.objects ?? [], settings);
      templates = parseTemplates(settings);
      metaCache.set(printerId, { items, templates });
    }

    if (unsubMeta) {
      unsubMeta();
      unsubMeta = null;
    }
    if (items.length === 0) return;

    const subObjects: Record<string, string[]> = {};
    for (const it of items) subObjects[it.id] = ['color_data'];

    unsubMeta = h.subscribe(
      subObjects,
      (d: any) => {
        if (gen === generation) applyDelta(d);
      },
      { immediate: true },
    );

    // SEED: статичная подсветка не шлёт дельт — после F5 цвет иначе не узнать
    const seeded = await h
      .request<any>('printer.objects.query', { objects: subObjects })
      .catch(() => null);
    if (gen === generation && seeded?.status) applyDelta(seeded.status);
  }

  // Hidden templates are a per-printer setting, even when the owner syncs settings globally.
  function safeSettings(): PluginSettingsApi | null {
    try {
      return api.settingsFor(printerId);
    } catch {
      return null;
    }
  }

  function readHidden(): void {
    const v = safeSettings()?.get<string[]>(HIDDEN_KEY);
    hidden = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  }

  function setTemplateHidden(name: string, hide: boolean): void {
    const next = hide ? [...new Set([...hidden, name])] : hidden.filter((n) => n !== name);
    const settings = safeSettings();
    if (!settings) throw new Error('LED settings are unavailable for this printer');
    settings.set(HIDDEN_KEY, next);
    hidden = next;
  }

  // --- память назначенных шаблонов ---
  function remember(it: LedItem, name: string | null, indices?: readonly number[] | null): void {
    const cur = assigned[it.id] ?? new Array<string | null>(it.count).fill(null);
    const next = [...cur];
    const all = !indices || indices.length === 0;
    for (let i = 0; i < it.count; i++) if (all || indices!.includes(i)) next[i] = name;
    assigned = { ...assigned, [it.id]: next };
  }

  function find(id: string): LedItem | null {
    return items.find((x) => x.id === id) ?? null;
  }

  // --- Actions ---
  /** Resolve the chip's All selection to every pixel, preserving display order. */
  function selectedIndices(it: LedItem, indices?: readonly number[] | null): number[] {
    if (!indices || indices.length === 0) return Array.from({ length: it.count }, (_, i) => i);
    return [...new Set(indices)].filter((i) => Number.isInteger(i) && i >= 0 && i < it.count).sort((a, b) => a - b);
  }

  /** Clear the active template before manual color so Klipper does not overwrite the next frame. */
  async function setColor(id: string, color: Rgbw, indices?: readonly number[] | null, signal?: AbortSignal): Promise<void> {
    const it = find(id);
    if (!it) return;
    if (!await script(`${buildSetTemplate(it, null, {}, indices)}\n${buildSetLed(it, color, indices)}`, signal)) return;
    if (isLit(color)) {
      lastOn.set(id, color);
      const remembered = [...(lastOnPixels.get(id) ?? Array<Rgbw | null>(it.count).fill(null))];
      for (const index of selectedIndices(it, indices)) remembered[index] = color;
      lastOnPixels.set(id, remembered);
    }
    remember(it, null, indices);
  }

  async function setOff(id: string, indices?: readonly number[] | null, signal?: AbortSignal): Promise<void> {
    await setColor(id, OFF, indices, signal);
  }

  async function toggle(id: string, signal?: AbortSignal): Promise<void> {
    const lit = (colors[id] ?? []).some(isLit);
    if (lit) await setOff(id, undefined, signal);
    else await setColor(id, lastOn.get(id) ?? [1, 1, 1, 0], undefined, signal);
  }

  /**
   * Toggle the chip selection and restore each pixel's own last lit color.
   * @param id Klipper LED object ID.
   * @param indices Zero-based selected pixels; an empty selection targets all pixels.
   * @param signal Action cancellation signal.
   * @returns When Moonraker acknowledges the selected-pixel command.
   */
  async function toggleSelection(id: string, indices?: readonly number[] | null, signal?: AbortSignal): Promise<void> {
    const it = find(id);
    if (!it) return;
    const selected = selectedIndices(it, indices);
    if (selected.length === 0) return;
    const current = colors[id] ?? [];
    if (selected.some((index) => isLit(current[index] ?? OFF))) {
      await setOff(id, selected, signal);
      return;
    }

    const remembered = lastOnPixels.get(id) ?? [];
    const fallback: Rgbw = it.hasWhite ? [0, 0, 0, 1] : [1, 1, 1, 0];
    const restore = selected.map((index) => ({ index, color: remembered[index] ?? fallback }));
    // Clear templates for the same pixels before applying their remembered colors.
    if (!await script(`${buildSetTemplate(it, null, {}, selected)}\n${buildSetLedPixels(it, restore)}`, signal)) return;
    remember(it, null, selected);
  }

  async function setTemplate(
    id: string,
    name: string | null,
    params: Record<string, string>,
    indices?: readonly number[] | null,
    signal?: AbortSignal,
  ): Promise<void> {
    const it = find(id);
    if (!it) return;
    if (!await script(buildSetTemplate(it, name, params, indices), signal)) return;
    remember(it, name, indices);
  }

  /** Шаблон, назначенный из UI на пиксель (или общий, если он одинаковый у всех выбранных). */
  function assignedTemplate(id: string, indices?: readonly number[] | null): string | null {
    const arr = assigned[id];
    if (!arr) return null;
    const pick = !indices || indices.length === 0 ? arr : indices.map((i) => arr[i] ?? null);
    const first = pick[0] ?? null;
    return pick.every((n) => n === first) ? first : null;
  }

  // Lifecycle
  function teardown(): void {
    generation++;
    if (unsubMeta) {
      unsubMeta();
      unsubMeta = null;
    }
    for (const u of unsubs.splice(0)) u();
  }

  async function init(): Promise<void> {
    const gen = ++generation;
    readHidden();
    const off = safeSettings()?.onChange(() => readHidden());
    if (off) unsubs.push(off);

    const h = safeHandle();
    if (!h) return;

    unsubs.push(
      h.onReady(() => {
        if (gen === generation) void loadMeta(gen);
      }),
    );
    unsubs.push(
      h.onNotify('notify_klippy_ready', () => {
        if (gen !== generation) return;
        metaCache.delete(printerId);
        // перезапуск Klipper сбрасывает все шаблоны
        assigned = {};
        void loadMeta(gen);
      }),
    );
    unsubs.push(
      h.onNotify('notify_config_changed', () => {
        if (gen !== generation) return;
        metaCache.delete(printerId);
        void loadMeta(gen);
      }),
    );

    await loadMeta(gen);
  }

  void init();

  return {
    get items() {
      return items;
    },
    get templates() {
      return templates;
    },
    /** шаблоны без скрытых пользователем */
    get visibleTemplates() {
      return templates.filter((t) => !hidden.includes(t.name));
    },
    get hiddenTemplates() {
      return hidden;
    },
    get colors() {
      return colors;
    },
    setColor,
    setOff,
    toggle,
    toggleSelection,
    setTemplate,
    assignedTemplate,
    setTemplateHidden,
    destroy: teardown,
  };
}

export type LedsStore = ReturnType<typeof createLedsCore>;

const keeper = createCoreKeeper<LedsStore>({
  create: (pid, api) => createLedsCore(api, pid),
  cap: 4,
});

/** Parse a selected pixel list without turning an invalid selection into "all". */
function parseIndices(raw: string | undefined, count: number): number[] | null {
  if (raw === undefined) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value) || !value.every(index => Number.isInteger(index) && index >= 0 && index < count)) return null;
    return value as number[];
  } catch { return null; }
}

/** Decode a committed RGBW color before it reaches Klipper. */
function parseColor(raw: string | undefined): Rgbw | null {
  try {
    const value: unknown = JSON.parse(raw ?? 'null');
    if (!Array.isArray(value) || value.length !== 4 ||
        !value.every(channel => typeof channel === 'number' && Number.isFinite(channel) && channel >= 0 && channel <= 1)) return null;
    return value as Rgbw;
  } catch { return null; }
}

/** Decode template parameters only from a string-to-string map. */
function parseTemplateParams(raw: string | undefined): Record<string, string> | null {
  try {
    const value: unknown = JSON.parse(raw ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        !Object.values(value).every(part => typeof part === 'string')) return null;
    return value as Record<string, string>;
  } catch { return null; }
}

/** Run one LED operation on the Action's printer and retain that core until completion.
 * @param api The owning Core Widgets API.
 * @param printerId Printer captured by the host Action.
 * @param operation The existing LED operation.
 * @param params Captured string selection and value.
 * @param signal Action cancellation signal.
 * @returns When the guarded request or setting write completes.
 */
export async function runLedCommand(
  api: PluginApi, printerId: string, operation: LedPrinterOperation,
  params: Readonly<Record<string, string>>, signal: AbortSignal,
): Promise<void> {
  if (!printerId || signal.aborted) return;
  const core = keeper.acquire(printerId, api);
  try {
    if (operation === 'hide-template') {
      const name = params.templateName;
      if (name && core.templates.some(template => template.name === name) &&
          (params.hidden === 'true' || params.hidden === 'false')) {
        core.setTemplateHidden(name, params.hidden === 'true');
      }
      return;
    }
    const item = core.items.find(entry => entry.id === params.ledId);
    if (!item) return;
    const indices = parseIndices(params.indices, item.count);
    if (indices === null) return;
    if (operation === 'toggle') await core.toggle(item.id, signal);
    else if (operation === 'toggle-selection') await core.toggleSelection(item.id, indices, signal);
    else if (operation === 'set-color') {
      const color = parseColor(params.color);
      if (color) await core.setColor(item.id, color, indices, signal);
    } else if (operation === 'set-template') {
      const name = params.templateName || null;
      const templateParams = parseTemplateParams(params.templateParams);
      if (templateParams && (!name || core.templates.some(template => template.name === name))) {
        await core.setTemplate(item.id, name, templateParams, indices, signal);
      }
    }
  } finally {
    keeper.release(printerId);
  }
}

/**
 * Хук LED (led / neopixel / dotstar / pca9533 / pca9632) и display_template.
 *
 * Без printerId — делегирующий store, следующий за активным принтером;
 * с printerId — прямое ядро с удержанием (fleet). Метаданные кэшируются
 * per-printer; инвалидация по notify_klippy_ready / notify_config_changed.
 */
export function useLeds(api: PluginApi, printerId?: string): LedsStore {
  if (printerId !== undefined) {
    const core = keeper.acquire(printerId, api);
    const offPrinters = api.onPrintersChange((printers) => {
      keeper.prune(printers.map((p) => p.id));
    });
    onDestroy(() => {
      offPrinters();
      keeper.release(printerId);
    });
    return core;
  }

  let heldPid = api.printer.id;
  keeper.acquire(heldPid, api);

  const offPrinter = api.onPrinterChange((p) => {
    keeper.release(heldPid);
    heldPid = p.id;
    keeper.acquire(heldPid, api);
  });

  const offPrinters = api.onPrintersChange((printers) => {
    keeper.prune(printers.map((p) => p.id));
  });

  onDestroy(() => {
    offPrinter();
    offPrinters();
    keeper.release(heldPid);
  });

  return createDelegateStore<LedsStore>(() => keeper.get(api.printer.id, api));
}

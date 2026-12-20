import { onDestroy } from 'svelte';

import type { PluginApi, MoonrakerProxyHandle, PluginSettingsApi } from '../../../../plugin-sdk/src/types';
import {
  createCoreKeeper,
  createDelegateStore,
} from '../../../shared/core-keeper/core-keeper';

import { parseMacroParams, type MacroParam } from '../../../shared/macro-params';
import { mapMacroHelp } from '../lib/macro-help';

export interface MacroItemCfg {
  alias?: string;
  color?: string | null;
  hidden?: boolean;
  confirm?: boolean;
}

export interface MacroGroupCfg {
  id: string;
  name: string;
  collapsed: boolean;
  macros: string[];
}

export interface MacrosCfg {
  groups: MacroGroupCfg[];
  items: Record<string, MacroItemCfg>;
  ui: { tooltips: boolean; ungroupedCollapsed: boolean };
  ungrouped: string[];
}

function emptyCfg(): MacrosCfg {
  return {
    groups: [],
    items: {},
    ui: { tooltips: true, ungroupedCollapsed: false },
    ungrouped: [],
  };
}

function createId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeCfg(slice: any): MacrosCfg {
  if (!slice || typeof slice !== 'object') return emptyCfg();
  return {
    groups: Array.isArray(slice.groups) ? slice.groups : [],
    items: slice.items && typeof slice.items === 'object' ? slice.items : {},
    ui: {
      tooltips: slice.ui?.tooltips !== false,
      ungroupedCollapsed: slice.ui?.ungroupedCollapsed === true,
    },
    ungrouped: Array.isArray(slice.ungrouped) ? slice.ungrouped : [],
  };
}

// ------------------------------------------------------------------
// Module-level: UI-state (editMode) + кэш live data per-printer.
// editMode — глобальный флаг режима редактирования страницы макросов
// (один на всё приложение, не per-printer).
// liveCache — кэш состава макросов + параметров; инвалидация по
// notify_klippy_ready / notify_config_changed.
// ------------------------------------------------------------------
let editMode = $state(false);

interface LiveCacheEntry {
  liveNames: string[];
  help: Record<string, string>;
  paramsByMacro: Record<string, MacroParam[]>;
  ts: number;
}
const liveCache = new Map<string, LiveCacheEntry>();

function invalidateLiveCache(printerId: string): void {
  liveCache.delete(printerId);
}

// ------------------------------------------------------------------
// Core factory: ядро СТАТИЧЕСКИ привязано к принтеру.
// Legacy-режим (без printerId) = делегат, следующий за активным принтером.
// Fleet-режим (с printerId) = прямое ядро с удержанием.
// ------------------------------------------------------------------
function createMacrosCore(api: PluginApi, printerId: string) {
  const settingsApi: PluginSettingsApi = api.settingsFor(printerId);

  let liveNames = $state<string[]>([]);
  let help = $state<Record<string, string>>({});
  let paramsByMacro = $state<Record<string, MacroParam[]>>({});
  let cfg = $state<MacrosCfg>(emptyCfg());

  let generation = 0;
  const unsubs: Array<() => void> = [];

  function safeHandle(): MoonrakerProxyHandle | null {
    try {
      return api.moonrakerFor(printerId);
    } catch {
      return null;
    }
  }

  // Settings (per-printer namespace с миграцией из старого device-global)
  function readCfg(): MacrosCfg {
    // Новый per-printer namespace
    const newCfg = settingsApi.get<MacrosCfg>('macros');
    if (newCfg && typeof newCfg === 'object') {
      return sanitizeCfg(newCfg);
    }

    // Fallback: старый device-global namespace (миграция)
    const oldAll = api.settingsFor(api.printer.id).get<{ byPrinter?: Record<string, MacrosCfg> }>('macros');
    const oldSlice = oldAll?.byPrinter?.[printerId];
    if (oldSlice && typeof oldSlice === 'object') {
      const sanitized = sanitizeCfg(oldSlice);
      settingsApi.set('macros', sanitized);
      return sanitized;
    }

    return emptyCfg();
  }

  function writeCfg(next: MacrosCfg): void {
    // Keep the visible draft unchanged if persistent storage rejects the edit.
    settingsApi.set('macros', next);
    cfg = next;
  }

  function commit(): void {
    writeCfg(JSON.parse(JSON.stringify(cfg)));
  }

  function restoreTransient(snapshot: MacrosCfg): void {
    // Drag previews mutate only this core; a rejected drop restores its pre-drag view.
    cfg = JSON.parse(JSON.stringify(snapshot)) as MacrosCfg;
  }

  function mutate(fn: (draft: MacrosCfg) => void): void {
    const draft = JSON.parse(JSON.stringify(cfg)) as MacrosCfg;
    fn(draft);
    writeCfg(draft);
  }

  /** Как mutate, но пишет в настройки только если что-то изменилось (сверка с живым составом). */
  function mutateIfChanged(fn: (draft: MacrosCfg) => void): void {
    const before = JSON.stringify(cfg);
    const draft = JSON.parse(before) as MacrosCfg;
    fn(draft);
    if (JSON.stringify(draft) !== before) writeCfg(draft);
  }

  // Macro + description (с кэшированием)
  async function loadLive(gen: number): Promise<void> {
    const h = safeHandle();
    if (!h) return;

    // Проверяем кэш
    const cached = liveCache.get(printerId);
    if (cached) {
      liveNames = cached.liveNames;
      help = cached.help;
      paramsByMacro = cached.paramsByMacro;
      return;
    }

    // Cache-miss: три параллельных запроса
    const [list, helpRes, cfgRes] = await Promise.all([
      h.request<any>('printer.objects.list').catch(() => null),
      h.request<any>('printer.gcode.help').catch(() => null),
      h.request<any>('printer.objects.query', { objects: { configfile: ['config'] } }).catch(() => null),
    ]);
    if (gen !== generation) return;

    if (!list) return;

    const names = ((list.objects ?? []) as string[])
      .filter((n) => n.startsWith('gcode_macro '))
      .map((n) => n.slice('gcode_macro '.length));

    if (names.length === 0) return;

    const helpMap = mapMacroHelp(names, helpRes);
    const cfgData = (cfgRes?.status?.configfile?.config ?? {}) as Record<string, any>;
    const pm: Record<string, MacroParam[]> = {};
    for (const n of names) {
      const body = cfgData[`gcode_macro ${n}`]?.gcode;
      if (typeof body === 'string') {
        const p = parseMacroParams(body);
        if (p.length > 0) pm[n] = p;
      }
    }

    liveNames = names;
    help = helpMap;
    paramsByMacro = pm;

    // Кэшируем
    liveCache.set(printerId, {
      liveNames: names,
      help: helpMap,
      paramsByMacro: pm,
      ts: Date.now(),
    });

    // Обновляем cfg (добавляем новые макросы в ungrouped, удаляем несуществующие)
    const knownSet = new Set(liveNames);
    mutateIfChanged((d) => {
      const groupedSet = new Set<string>();
      for (const g of d.groups) for (const n of g.macros) groupedSet.add(n);
      const presentSet = new Set(d.ungrouped);

      for (const g of d.groups) g.macros = g.macros.filter((n) => knownSet.has(n));
      d.ungrouped = d.ungrouped.filter((n) => knownSet.has(n));

      for (const n of liveNames) {
        if (!groupedSet.has(n) && !presentSet.has(n)) {
          d.ungrouped.push(n);
        }
      }
    });
  }

  // Show
  function itemOf(name: string): MacroItemCfg {
    return cfg.items[name] ?? {};
  }

  function isKnown(n: string): boolean {
    return liveNames.includes(n);
  }

  function isHidden(name: string): boolean {
    const h = cfg.items[name]?.hidden;
    if (typeof h === 'boolean') return h;
    return name.startsWith('_');
  }

  function viewGroups(): Array<MacroGroupCfg & { macros: string[] }> {
    return cfg.groups.map((g) => ({
      ...g,
      macros: g.macros.filter((n) => isKnown(n) && !isHidden(n)),
    }));
  }

  function ungrouped(): string[] {
    return cfg.ungrouped.filter((n) => isKnown(n) && !isHidden(n));
  }

  function hiddenList(): string[] {
    return liveNames.filter((n) => isHidden(n));
  }

  function groupOf(name: string): string {
    for (const g of cfg.groups) if (g.macros.includes(name)) return g.id;
    return '';
  }

  function containerOf(name: string): { container: string; index: number } {
    for (const g of cfg.groups) {
      const i = g.macros.indexOf(name);
      if (i >= 0) return { container: g.id, index: i };
    }
    return { container: '', index: cfg.ungrouped.indexOf(name) };
  }

  // Live DnD: transient-reorder
  function placeMacroTransient(name: string, container: string, index: number): void {
    const fromGroup = cfg.groups.find((g) => g.macros.includes(name));
    const toGroup = container ? cfg.groups.find((g) => g.id === container) : null;
    const fromArr = fromGroup ? fromGroup.macros : cfg.ungrouped;
    const toArr = toGroup ? toGroup.macros : cfg.ungrouped;

    const cur = fromArr.indexOf(name);
    if (cur < 0) return;

    let idx = Math.max(0, Math.min(index, toArr.length));

    if (fromArr === toArr) {
      if (cur === idx || cur + 1 === idx) return;
      fromArr.splice(cur, 1);
      if (cur < idx) idx--;
      toArr.splice(idx, 0, name);
    } else {
      fromArr.splice(cur, 1);
      toArr.splice(idx, 0, name);
    }

    const item = cfg.items[name] ?? (cfg.items[name] = {});
    if (item.hidden) item.hidden = false;
  }

  function moveGroupTransient(dragId: string, index: number): void {
    const cur = cfg.groups.findIndex((g) => g.id === dragId);
    if (cur < 0) return;
    let idx = Math.max(0, Math.min(index, cfg.groups.length));
    if (cur === idx || cur + 1 === idx) return;
    const [g] = cfg.groups.splice(cur, 1);
    if (!g) return;
    if (cur < idx) idx--;
    cfg.groups.splice(idx, 0, g);
  }

  // Actions with persist
  async function run(script: string): Promise<void> {
    const handle = safeHandle();
    if (!handle) throw new Error('Macros printer is unavailable');
    // Returning Moonraker's Promise keeps the owning Action busy through guards and failures.
    await handle.request('printer.gcode.script', { script });
  }

  function setEditMode(v: boolean): void {
    editMode = v;
  }

  function toggleCollapsed(id: string): void {
    mutate((d) => {
      const g = d.groups.find((x) => x.id === id);
      if (g) g.collapsed = !g.collapsed;
    });
  }

  function toggleUngrouped(): void {
    mutate((d) => {
      d.ui.ungroupedCollapsed = !d.ui.ungroupedCollapsed;
    });
  }

  function addGroup(name: string): void {
    mutate((d) => {
      d.groups.push({ id: createId(), name: name || 'Group', collapsed: false, macros: [] });
    });
  }

  function renameGroup(id: string, name: string): void {
    mutate((d) => {
      const g = d.groups.find((x) => x.id === id);
      if (g) g.name = name;
    });
  }

  function deleteGroup(id: string): void {
    mutate((d) => {
      const g = d.groups.find((x) => x.id === id);
      if (!g) return;
      d.groups = d.groups.filter((x) => x.id !== id);
      for (const n of g.macros) {
        if (!d.ungrouped.includes(n)) d.ungrouped.push(n);
      }
    });
  }

  function moveMacro(name: string, groupId: string): void {
    mutate((d) => {
      d.ungrouped = d.ungrouped.filter((n) => n !== name);
      for (const g of d.groups) g.macros = g.macros.filter((n) => n !== name);
      if (groupId) {
        const g = d.groups.find((x) => x.id === groupId);
        if (g && !g.macros.includes(name)) g.macros.push(name);
      } else {
        if (!d.ungrouped.includes(name)) d.ungrouped.push(name);
      }
      const item = d.items[name] ?? (d.items[name] = {});
      item.hidden = false;
    });
  }

  function setAlias(name: string, alias: string): void {
    mutate((d) => {
      const item = d.items[name] ?? (d.items[name] = {});
      if (alias.trim()) item.alias = alias.trim();
      else delete item.alias;
    });
  }

  function setColor(name: string, color: string | null): void {
    mutate((d) => {
      const item = d.items[name] ?? (d.items[name] = {});
      item.color = color;
    });
  }

  function setHidden(name: string, hidden: boolean): void {
    mutate((d) => {
      const item = d.items[name] ?? (d.items[name] = {});
      item.hidden = hidden;
      if (hidden) {
        d.ungrouped = d.ungrouped.filter((n) => n !== name);
        for (const g of d.groups) g.macros = g.macros.filter((n) => n !== name);
      } else if (!d.ungrouped.includes(name)) {
        let inGroup = false;
        for (const g of d.groups) {
          if (g.macros.includes(name)) {
            inGroup = true;
            break;
          }
        }
        if (!inGroup) d.ungrouped.push(name);
      }
    });
  }

  function setConfirm(name: string, confirm: boolean): void {
    mutate((d) => {
      const item = d.items[name] ?? (d.items[name] = {});
      item.confirm = confirm;
    });
  }

  function setTooltips(v: boolean): void {
    mutate((d) => {
      d.ui.tooltips = v;
    });
  }

  // Lifecycle
  function teardown(): void {
    generation++;
    for (const u of unsubs.splice(0)) u();
  }

  async function init(): Promise<void> {
    const gen = ++generation;
    const h = safeHandle();
    cfg = readCfg();
    if (!h) return;

    unsubs.push(
      h.onReady(() => {
        if (gen === generation) void loadLive(gen);
      }),
    );
    unsubs.push(
      h.onNotify('notify_klippy_ready', () => {
        if (gen !== generation) return;
        invalidateLiveCache(printerId);
        void loadLive(gen);
      }),
    );
    unsubs.push(
      h.onNotify('notify_config_changed', () => {
        if (gen !== generation) return;
        invalidateLiveCache(printerId);
        void loadLive(gen);
      }),
    );

    // Settings onChange (per-printer namespace). The host passes an EMPTY key, so re-read the
    // value instead of matching it; the JSON check skips unrelated writes (and our own echo).
    let appliedCfg = JSON.stringify(settingsApi.get<MacrosCfg>('macros'));
    unsubs.push(
      settingsApi.onChange(() => {
        const newCfg = settingsApi.get<MacrosCfg>('macros');
        const sig = JSON.stringify(newCfg);
        if (sig === appliedCfg) return;
        appliedCfg = sig;
        if (newCfg && typeof newCfg === 'object') {
          cfg = sanitizeCfg(newCfg);
        }
      }),
    );

    await loadLive(gen);
  }

  void init();

  function destroy(): void {
    teardown();
  }

  return {
    get liveNames() {
      return liveNames;
    },
    get help() {
      return help;
    },
    get cfg() {
      return cfg;
    },
    get paramsByMacro() {
      return paramsByMacro;
    },
    get editMode() {
      return editMode;
    },
    itemOf,
    viewGroups,
    ungrouped,
    isHidden,
    hiddenList,
    groupOf,
    containerOf,
    run,
    setEditMode,
    toggleCollapsed,
    toggleUngrouped,
    addGroup,
    renameGroup,
    deleteGroup,
    moveMacro,
    setAlias,
    setColor,
    setHidden,
    setConfirm,
    setTooltips,
    placeMacroTransient,
    moveGroupTransient,
    commit,
    restoreTransient,
    destroy,
  };
}

export type MacrosStore = ReturnType<typeof createMacrosCore>;

// ------------------------------------------------------------------
// Keeper: ядра живут per-printer, переживают unmount (keep-alive).
// ------------------------------------------------------------------
const keeper = createCoreKeeper<MacrosStore>({
  create: (pid, api) => createMacrosCore(api, pid),
  cap: 4,
});

/** Use the core of an Action's captured printer for the full operation.
 * @param api The owning Core Widgets API.
 * @param printerId The printer fixed when the Action started.
 * @param operation The work to perform with that printer's settings and live macros.
 * @returns The operation result after releasing its temporary core reference.
 */
export async function withMacrosCore<T>(
  api: PluginApi, printerId: string, operation: (core: MacrosStore) => T | Promise<T>,
): Promise<T> {
  const core = keeper.acquire(printerId, api);
  try {
    return await operation(core);
  } finally {
    keeper.release(printerId);
  }
}

/**
 * Хук макросов.
 *
 * Без printerId — legacy: делегирующий store, следующий за активным принтером;
 * refcount на текущего принтера, ядра других принтеров живут в keeper по
 * политике keep-alive. С printerId — fleet: прямое ядро с удержанием.
 *
 * Live data (состав макросов + параметры) кэшируются per-printer;
 * инвалидация по notify_klippy_ready / notify_config_changed.
 * Settings персистятся в per-printer namespace (с миграцией из старого
 * device-global namespace).
 */
export function useMacros(api: PluginApi, printerId?: string): MacrosStore {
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

  // Делегат: каждое чтение уходит в ядро ТЕКУЩЕГО активного принтера;
  // сигнал api.printer.id даёт реактивность смены вкладки.
  return createDelegateStore<MacrosStore>(() => keeper.get(api.printer.id, api));
}

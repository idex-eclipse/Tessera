import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import type { ActionContext, PluginApi } from '../../../../plugin-sdk/src/types';

const state = vi.hoisted(() => ({
  api: null as PluginApi | null,
  ids: [] as string[],
  fail: false,
  confirm: false,
  editMode: false,
  settingResult: 'done',
  restores: [] as unknown[],
}));

vi.mock('../../../../plugin-sdk/src/svelte/index', async () => ({
  useWidget: () => state.api,
  usePluginApi: () => state.api,
  useI18n: () => ({ t: (key: string) => key }),
  ExtensionPoint: (await import('../../leds/__tests__/ext-point-stub.svelte')).default,
}));
vi.mock('../data/use-macros.svelte.ts', () => ({
  useMacros: () => ({
    liveNames: ['HELLO'], help: {}, paramsByMacro: {}, get editMode() { return state.editMode; },
    cfg: { ui: { tooltips: true, ungroupedCollapsed: false }, groups: [], ungrouped: ['HELLO'], items: {} },
    itemOf: () => ({ confirm: state.confirm }), viewGroups: () => [], ungrouped: () => ['HELLO'],
    hiddenList: () => [], isHidden: () => false, groupOf: () => '', containerOf: () => ({ container: '', index: 0 }),
  }),
  withMacrosCore: async (_api: unknown, _printerId: string,
    operation: (core: { restoreTransient: (snapshot: unknown) => void }) => unknown) =>
    operation({ restoreTransient: snapshot => { state.restores.push(snapshot); } }),
}));
vi.mock('../../../shared/klippy-state/use-klippy-state.svelte', () => ({
  useKlippyState: () => ({ ready: true, state: 'ready' }),
}));
vi.mock('../actions', () => {
  const context = { printerId: 'target', pageId: null, viewId: 'macro-view', params: {} };
  const signal = new AbortController().signal;
  type SurfaceContext = { printerId: string; pageId: null; viewId: string; params: Record<string, string> };
  return {
    invokeMacrosAction: async (_api: unknown, _el: unknown, id: string,
      run: (context: SurfaceContext, signal: AbortSignal) => unknown) => {
      state.ids.push(id);
      try { await run(context, signal); return 'done'; } catch { return 'failed'; }
    },
    macrosControls: () => ({
      button: (node: HTMLButtonElement, binding: { id: string; params?: Record<string, string>; enabled?: (ctx: SurfaceContext) => boolean; run: (ctx: SurfaceContext, signal: AbortSignal) => unknown }) => {
        const click = () => {
          const selected = { ...context, params: binding.params ?? {} };
          if (binding.enabled?.(selected) === false) return;
          state.ids.push(binding.id);
          void binding.run(selected, signal);
        };
        node.addEventListener('click', click);
        return { destroy: () => node.removeEventListener('click', click) };
      },
      change: () => ({ destroy: () => {} }),
    }),
    macrosActionBridge: (_api: unknown, ids: Record<string, string>) => ({
      invoke: async (_el: unknown, id: string, run: (context: SurfaceContext, signal: AbortSignal) => unknown) => {
        state.ids.push(ids[id] ?? id);
        try { await run(context, signal); } catch { /* A failed host Action reports the error and keeps its dialog open. */ }
      },
    }),
    createMacroColorCommitter: () => ({ commit: () => {}, dispose: () => {} }),
    executeMacroRun: async () => { if (state.fail) throw new Error('Rejected macro'); },
    executeMacroSetting: async () => {},
    invokeMacroSetting: async (_api: unknown, _el: unknown, id: string) => {
      state.ids.push(id);
      return state.settingResult;
    },
  };
});

import MacrosWidget from '../components/widgets/Macros/MacrosWidget.svelte';
import MacroChip from '../components/chips/MacroChip.svelte';
import MacroChipPicker from '../components/chips/MacroChipPicker.svelte';
import MacroParamsMenu from '../components/shared/MacroParamsMenu.svelte';
import MacrosHeader from '../components/widgets/Macros/MacrosHeader.svelte';

/** Mount one Macros surface with its owner API and localized labels. */
function fixture(component: typeof MacrosWidget | typeof MacroChip | typeof MacroChipPicker | typeof MacrosHeader) {
  state.ids = [];
  const api = {
    printer: { id: 'target' },
    i18n: { t: (key: string) => key },
    actions: { invalidate: () => {} },
    onPrinterChange: () => () => {},
    moonrakerFor: () => ({ subscribe: () => () => {} }),
  } as unknown as PluginApi;
  state.api = api;
  const target = document.createElement('div');
  document.body.append(target);
  const mounted = component === MacroChip
    ? mount(MacroChip, { target, props: { params: { chipId: 'HELLO' } } })
    : component === MacroChipPicker
      ? mount(MacroChipPicker, { target, props: { params: {} } })
      : component === MacrosHeader
        ? mount(MacrosHeader, { target })
        : mount(MacrosWidget, { target });
  flushSync();
  return { target, stop: () => { unmount(mounted); target.remove(); state.api = null; } };
}

describe('Macros mounted controls', () => {
  it('uses the printer action for a widget button and keeps failed confirmation open', async () => {
    state.confirm = true;
    state.fail = true;
    const f = fixture(MacrosWidget);
    try {
      (f.target.querySelector('.macro-btn') as HTMLButtonElement).click();
      flushSync();
      expect(state.ids).toContain('macros-open-run-confirm');
      (f.target.querySelector('.dialog-footer .btn:not(.btn-secondary)') as HTMLButtonElement).click();
      await new Promise(resolve => setTimeout(resolve, 0));
      flushSync();
      expect(state.ids).toContain('macros-run');
      expect(f.target.querySelector('.dialog')).not.toBeNull();
    } finally { f.stop(); state.fail = false; state.confirm = false; }
  });

  it('routes chip Enter and Escape through its local view actions', () => {
    state.confirm = false;
    state.fail = false;
    const f = fixture(MacroChip);
    try {
      const chip = f.target.querySelector('.chip') as HTMLElement;
      chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      flushSync();
      expect(state.ids).toContain('macros-open-chip');
      expect(f.target.querySelector('.chip-popover')).not.toBeNull();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      flushSync();
      expect(state.ids).toContain('macros-close-chip');
      expect(f.target.querySelector('.chip-popover')).toBeNull();
    } finally { f.stop(); }
  });

  it('saves a completed drag once through a printer action', async () => {
    state.editMode = true;
    const f = fixture(MacrosWidget);
    try {
      const macro = f.target.querySelector('.macro-btn') as HTMLButtonElement;
      const group = f.target.querySelector('.grp') as HTMLElement;
      macro.dispatchEvent(new Event('dragstart', { bubbles: true }));
      group.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
      macro.dispatchEvent(new Event('dragend', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(state.ids.filter(id => id === 'macros-commit-order')).toHaveLength(1);
    } finally { f.stop(); state.editMode = false; }
  });

  it('restores the draft order when the save action fails', async () => {
    state.editMode = true;
    state.settingResult = 'failed';
    state.restores = [];
    const f = fixture(MacrosWidget);
    try {
      (f.target.querySelector('.macro-btn') as HTMLButtonElement)
        .dispatchEvent(new Event('dragstart', { bubbles: true }));
      (f.target.querySelector('.grp') as HTMLElement)
        .dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(state.restores).toHaveLength(1));
      expect(state.ids).toContain('macros-commit-order');
    } finally { f.stop(); state.editMode = false; state.settingResult = 'done'; }
  });

  it('routes picker sections and the chip selection event through view actions', () => {
    const f = fixture(MacroChipPicker);
    const picks: string[] = [];
    f.target.addEventListener('mpu:chip-pick', event => {
      picks.push((event as CustomEvent<{ id: string }>).detail.id);
    });
    try {
      (f.target.querySelector('.pacc-head') as HTMLButtonElement).click();
      flushSync();
      (f.target.querySelector('.picker-item') as HTMLButtonElement).click();
      expect(state.ids).toContain('macros-toggle-picker-section');
      expect(state.ids).toContain('macros-pick-chip');
      expect(picks).toEqual(['HELLO']);
    } finally { f.stop(); }
  });

  it('uses a view action for the header settings Escape key', () => {
    const f = fixture(MacrosHeader);
    try {
      const settings = f.target.querySelector('button[title="widgets.macros.settings"]') as HTMLButtonElement;
      settings.click();
      flushSync();
      expect(state.ids).toContain('macros-toggle-settings');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      flushSync();
      expect(state.ids).toContain('macros-escape-header');
      expect(f.target.querySelector('.menu')).toBeNull();
    } finally { f.stop(); }
  });

  it('routes parameter Enter and Escape through the owning view', () => {
    const ids: string[] = [];
    const values: Array<Record<string, string>> = [];
    let closed = false;
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(MacroParamsMenu, { target, props: {
      name: 'HELLO',
      params: [{ name: 'COUNT', type: 'int', def: null, required: true }],
      anchor: { left: 10, right: 30, top: 10, bottom: 30 },
      onRun: (selection: Record<string, string>) => { values.push(selection); },
      onClose: () => { closed = true; },
      actionBridge: { invoke: async (_el: Element, id: string,
        run: (context: ActionContext | null, signal: AbortSignal | null) => void | Promise<unknown>) => {
        ids.push(id);
        await run({ printerId: 'target', pageId: null, viewId: 'macro-view', params: {} }, new AbortController().signal);
      } },
    } });
    try {
      flushSync();
      const input = target.querySelector('.mpm-input') as HTMLInputElement;
      input.value = '2';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(ids).toContain('params-submit');
      expect(values).toEqual([{ COUNT: '2' }]);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(ids).toContain('params-close');
      expect(closed).toBe(true);
    } finally { unmount(component); target.remove(); }
  });
});

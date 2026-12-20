import { describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, ActionView, MpuParams, PluginApi } from '../../../../plugin-sdk/src/types';
import { createMacroColorCommitter, invokeMacroSetting, invokeMacrosAction, setupMacrosActions } from '../actions';

const state = vi.hoisted(() => ({ setColor: vi.fn() }));
vi.mock('../data/use-macros.svelte', () => ({
  withMacrosCore: async (_api: unknown, _printerId: string, operation: (core: unknown) => unknown) =>
    operation({ liveNames: ['HELLO'], cfg: { groups: [] }, setColor: state.setColor }),
}));

/** Fake the host's per-printer busy reservation and mounted view. */
function fixture() {
  let printerId = 'macros-target';
  const printerListeners = new Set<() => void>();
  const definitions = new Map<string, ActionDefinition>();
  const listeners = new Set<() => void>();
  const running = new Set<string>();
  const errors: unknown[] = [];
  const context = (params: Readonly<MpuParams> = {}): ActionContext => ({
    printerId, pageId: null, viewId: 'macro-view', params,
  });
  const notify = () => { for (const listener of listeners) listener(); };
  const view: ActionView = {
    id: 'macro-view',
    state(id, params) {
      return { enabled: definitions.get(id)?.isEnabled?.(context(params)) === true && !running.has(id), busy: running.has(id) };
    },
    async invoke(id, params) {
      const definition = definitions.get(id);
      if (!definition?.isEnabled?.(context(params))) return 'unavailable';
      if (running.has(id)) return 'busy';
      const captured = context(params);
      running.add(id);
      notify();
      try { await definition.execute(captured, new AbortController().signal); return 'done'; }
      catch (error) { errors.push(error); return 'failed'; }
      finally { running.delete(id); notify(); }
    },
  };
  const actions = {
    register(definition: ActionDefinition) {
      definitions.set(definition.id, definition);
      return () => { definitions.delete(definition.id); notify(); };
    },
    view: () => view,
    invalidate: notify,
    onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const api = {
    actions,
    onPrinterChange(listener: () => void) { printerListeners.add(listener); return () => { printerListeners.delete(listener); }; },
  } as unknown as PluginApi;
  const off = setupMacrosActions(api);
  const element = document.createElement('div');
  document.body.append(element);
  return {
    api, definitions, element, listeners, errors,
    printer: () => printerId,
    changePrinter(id: string) { printerId = id; for (const listener of printerListeners) listener(); },
    dispose() { element.remove(); off(); },
  };
}

describe('Macros Action registration', () => {
  it('registers printer work and view controls, then disposes them', () => {
    const f = fixture();
    expect(f.definitions.get('macros-run')?.target).toBe('printer');
    expect(f.definitions.get('macros-set-alias')?.target).toBe('printer');
    expect(f.definitions.get('macros-commit-order')?.target).toBe('printer');
    expect(f.definitions.get('macros-open-chip')?.target).toBe('view');
    expect(f.definitions.get('macros-submit-params')?.target).toBe('view');
    f.dispose();
    expect(f.definitions.size).toBe(0);
  });

  it('applies a color through the registered printer action', async () => {
    const f = fixture();
    state.setColor.mockReset();
    try {
      const result = await invokeMacroSetting(f.api, f.element, 'macros-set-color',
        { name: 'HELLO', value: '#abcdef' });
      expect(f.errors).toEqual([]);
      expect(result).toBe('done');
      expect(state.setColor).toHaveBeenCalledWith('HELLO', '#abcdef');
    } finally { f.dispose(); state.setColor.mockReset(); }
  });

  it('sends only the latest dragged color after a busy reservation', async () => {
    const f = fixture();
    state.setColor.mockReset();
    let finish!: () => void;
    const busy = new Promise<void>(resolve => { finish = resolve; });
    const other = invokeMacrosAction(f.api, f.element, 'macros-set-color', () => busy);
    const committer = createMacroColorCommitter(f.api, () => f.element, f.printer);
    try {
      committer.commit('HELLO', '#111111');
      await vi.waitFor(() => expect(f.listeners.size).toBe(1));
      committer.commit('HELLO', '#abcdef');
      expect(state.setColor).not.toHaveBeenCalled();
      finish();
      await other;
      await vi.waitFor(() => expect(state.setColor).toHaveBeenCalledOnce());
      expect(state.setColor).toHaveBeenCalledWith('HELLO', '#abcdef');
    } finally { committer.dispose(); f.dispose(); state.setColor.mockReset(); }
  });

  it('drops pending color after the originating printer changes', async () => {
    const f = fixture();
    state.setColor.mockReset();
    let finish!: () => void;
    const other = invokeMacrosAction(f.api, f.element, 'macros-set-color',
      () => new Promise<void>(resolve => { finish = resolve; }));
    const committer = createMacroColorCommitter(f.api, () => f.element, f.printer);
    try {
      committer.commit('HELLO', '#123456');
      await vi.waitFor(() => expect(f.listeners.size).toBe(1));
      f.changePrinter('other-printer');
      finish();
      await other;
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(state.setColor).not.toHaveBeenCalled();
    } finally { committer.dispose(); f.dispose(); state.setColor.mockReset(); }
  });
});

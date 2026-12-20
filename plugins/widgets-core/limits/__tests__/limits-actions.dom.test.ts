import { describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, ActionView, MpuParams, PluginApi } from '../../../../plugin-sdk/src/types';
import { createLimitCommitter, executeLimitAction, invokeLimitsAction, setupLimitsActions } from '../actions';

const state = vi.hoisted(() => ({ command: vi.fn() }));
vi.mock('../data/use-limits.svelte.ts', () => ({ runLimitCommand: (...args: unknown[]) => state.command(...args) }));

/** A host fixture captures printer and busy state just as the real Action view does. */
function fixture() {
  let printerId = 'limits-printer';
  const printerListeners = new Set<() => void>();
  const definitions = new Map<string, ActionDefinition>();
  const listeners = new Set<() => void>();
  const running = new Set<string>();
  const context = (params: Readonly<MpuParams> = {}): ActionContext => ({
    printerId, pageId: null, viewId: 'limits-test-view', params,
  });
  const notify = () => { for (const listener of listeners) listener(); };
  const view: ActionView = {
    id: 'limits-test-view',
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
      catch { return 'failed'; }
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
  const off = setupLimitsActions(api);
  const element = document.createElement('div');
  document.body.append(element);
  return {
    api, definitions, element,
    printer: () => printerId,
    changePrinter(id: string) { printerId = id; for (const listener of printerListeners) listener(); },
    dispose() { element.remove(); off(); },
  };
}

describe('Limits actions', () => {
  it('registers four printer commands and a view toggle, then disposes them', () => {
    const f = fixture();
    expect([...f.definitions.values()].map(item => item.target)).toEqual([
      'printer', 'printer', 'printer', 'printer', 'view',
    ]);
    f.dispose();
    expect(f.definitions.size).toBe(0);
  });

  it('sends the captured printer and value, and reports command failures', async () => {
    const f = fixture();
    state.command.mockResolvedValue(undefined);
    try {
      const result = await invokeLimitsAction(f.api, f.element, 'limits-set-velocity',
        (context, signal) => executeLimitAction(f.api, context, signal, 'velocity'), { value: '125' });
      expect(result).toBe('done');
      expect(state.command).toHaveBeenLastCalledWith(f.api, 'limits-printer', 'velocity', 125, expect.any(AbortSignal));
      f.changePrinter('other-printer');
      state.command.mockRejectedValueOnce(new Error('Moonraker rejected'));
      const failed = await invokeLimitsAction(f.api, f.element, 'limits-set-accel',
        (context, signal) => executeLimitAction(f.api, context, signal, 'accel'), { value: '500' });
      expect(failed).toBe('failed');
      expect(state.command).toHaveBeenLastCalledWith(f.api, 'other-printer', 'accel', 500, expect.any(AbortSignal));
    } finally { state.command.mockReset(); f.dispose(); }
  });

  it('keeps only the latest field value while a prior request is busy', async () => {
    const f = fixture();
    let finish!: () => void;
    state.command.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }))
      .mockResolvedValue(undefined);
    const committer = createLimitCommitter(f.api, () => f.element, f.printer, () => true);
    try {
      committer.commit('mcr', 0.1);
      await vi.waitFor(() => expect(state.command).toHaveBeenCalledTimes(1));
      committer.commit('mcr', 0.2);
      committer.commit('mcr', 0.5);
      finish();
      await vi.waitFor(() => expect(state.command).toHaveBeenCalledTimes(2));
      expect(state.command.mock.calls.map(call => call[3])).toEqual([0.1, 0.5]);
    } finally { committer.dispose(); state.command.mockReset(); f.dispose(); }
  });

  it('drops queued values after a printer switch and blocks unavailable commits', async () => {
    const f = fixture();
    let ready = true;
    let finish!: () => void;
    state.command.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }))
      .mockResolvedValue(undefined);
    const committer = createLimitCommitter(f.api, () => f.element, f.printer, () => ready);
    try {
      committer.commit('scv', 0);
      await vi.waitFor(() => expect(state.command).toHaveBeenCalledTimes(1));
      committer.commit('scv', 1);
      f.changePrinter('other-printer');
      ready = false;
      committer.commit('scv', 2);
      finish();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(state.command).toHaveBeenCalledTimes(1);
    } finally { committer.dispose(); state.command.mockReset(); f.dispose(); }
  });

  it('retries the latest value when another view releases the field action', async () => {
    const f = fixture();
    let finish!: () => void;
    const busy = new Promise<void>(resolve => { finish = resolve; });
    state.command.mockResolvedValue(undefined);
    const other = invokeLimitsAction(f.api, f.element, 'limits-set-velocity', () => busy);
    const committer = createLimitCommitter(f.api, () => f.element, f.printer, () => true);
    try {
      committer.commit('velocity', 100);
      await Promise.resolve();
      committer.commit('velocity', 150);
      expect(state.command).not.toHaveBeenCalled();
      finish();
      await other;
      await vi.waitFor(() => expect(state.command).toHaveBeenCalledOnce());
      expect(state.command.mock.calls[0]?.[3]).toBe(150);
    } finally { committer.dispose(); state.command.mockReset(); f.dispose(); }
  });
});

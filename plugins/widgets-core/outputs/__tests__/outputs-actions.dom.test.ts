import { describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, ActionView, MpuParams, PluginApi } from '../../../../plugin-sdk/src/types';
import { createOutputCommitter, invokeOutputsAction, setupOutputsActions } from '../actions';

const state = vi.hoisted(() => ({ command: vi.fn() }));
vi.mock('../data/use-outputs.svelte.ts', () => ({
  withOutputsCore: async (_api: unknown, printerId: string, operation: (core: unknown) => unknown) =>
    operation({ setValue: (id: string, value: number, signal: AbortSignal) => state.command(printerId, id, value, signal) }),
}));

/** Model host capture and printer reservations for a mounted Outputs view. */
function fixture() {
  let printerId = 'outputs-printer';
  const printerListeners = new Set<() => void>();
  const definitions = new Map<string, ActionDefinition>();
  const listeners = new Set<() => void>();
  const running = new Set<string>();
  const context = (params: Readonly<MpuParams> = {}): ActionContext => ({
    printerId, pageId: null, viewId: 'outputs-view', params,
  });
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const view: ActionView = {
    id: 'outputs-view',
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
  const api = {
    actions: {
      register(definition: ActionDefinition) { definitions.set(definition.id, definition); return () => definitions.delete(definition.id); },
      view: () => view, invalidate: notify,
      onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    },
    onPrinterChange(listener: () => void) { printerListeners.add(listener); return () => { printerListeners.delete(listener); }; },
  } as unknown as PluginApi;
  const off = setupOutputsActions(api);
  const element = document.createElement('div');
  document.body.append(element);
  return {
    api, definitions, element,
    printer: () => printerId,
    changePrinter(id: string) { printerId = id; for (const listener of printerListeners) listener(); },
    stop() { element.remove(); off(); },
  };
}

describe('Outputs actions', () => {
  it('registers printer and view controls, then disposes them', () => {
    const f = fixture();
    expect([...f.definitions.values()].map(item => item.target)).toEqual([
      'printer', 'view', 'view', 'view', 'view', 'view',
    ]);
    f.stop();
    expect(f.definitions.size).toBe(0);
  });

  it('keeps the newest pending value per output and preserves other outputs', async () => {
    const f = fixture();
    let finish!: () => void;
    state.command.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }))
      .mockResolvedValue(undefined);
    const committer = createOutputCommitter(f.api, () => f.element, f.printer, () => true);
    try {
      const first = committer.commit('fan', 0.1);
      await vi.waitFor(() => expect(state.command).toHaveBeenCalledTimes(1));
      const superseded = committer.commit('fan', 0.2);
      const other = committer.commit('output_pin lamp', 1);
      const newest = committer.commit('fan', 0.5);
      expect(await superseded).toBe('cancelled');
      finish();
      expect(await Promise.all([first, newest, other])).toEqual(['done', 'done', 'done']);
      expect(state.command.mock.calls.map(call => [call[1], call[2]])).toEqual([
        ['fan', 0.1], ['fan', 0.5], ['output_pin lamp', 1],
      ]);
    } finally { committer.dispose(); state.command.mockReset(); f.stop(); }
  });

  it('drops queued values on printer switch and retries after another view releases the action', async () => {
    const f = fixture();
    let finish!: () => void;
    const busy = new Promise<void>(resolve => { finish = resolve; });
    state.command.mockResolvedValue(undefined);
    const other = invokeOutputsAction(f.api, f.element, 'outputs-set-value', () => busy);
    const committer = createOutputCommitter(f.api, () => f.element, f.printer, () => true);
    try {
      const queued = committer.commit('fan', 0.7);
      await Promise.resolve();
      finish();
      await other;
      expect(await queued).toBe('done');
      expect(state.command).toHaveBeenCalledWith('outputs-printer', 'fan', 0.7, expect.any(AbortSignal));

      let finishSecond!: () => void;
      state.command.mockImplementationOnce(() => new Promise<void>(resolve => { finishSecond = resolve; }));
      const inflight = committer.commit('fan', 0.2);
      await vi.waitFor(() => expect(state.command).toHaveBeenCalledTimes(2));
      const discarded = committer.commit('fan', 0.9);
      f.changePrinter('other-printer');
      expect(await discarded).toBe('cancelled');
      finishSecond();
      await inflight;
      expect(state.command).toHaveBeenCalledTimes(2);
    } finally { committer.dispose(); state.command.mockReset(); f.stop(); }
  });
});

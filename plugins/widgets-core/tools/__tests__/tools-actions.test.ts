import { describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, ActionView, MpuParams, PluginApi } from '../../../../plugin-sdk/src/types';
import { createToolsTuningCommitter, executeToolsAction, invokeToolsPrinterAction, setupToolsActions } from '../actions';

const state = vi.hoisted(() => ({
  cores: new Map<string, ReturnType<typeof makeCore>>(),
  ready: true,
}));

/** Model the known printer configuration without starting a Svelte component. */
function makeCore() {
  return {
    meta: { ready: true, tools: ['T0'], extruders: ['extruder'], steppers: ['stepper_x'],
      hasDualCarriage: true, hasRetraction: true },
    th: { printState: 'standby', activeExtruder: 'extruder', dcModes: { 'dual_carriage carriage_1': 'PRIMARY' } },
    ui: { directMode: false, steps: [1, 10] }, forceMove: false,
    isDirectActive: false, directHomed: false, hasQgl: true, hasZTilt: true,
    homed: (axis: string) => axis === 'X', coldBlocked: () => false,
    jog: vi.fn(async (_axis: string, _distance: number) => {}),
    homeAll: vi.fn(async () => {}),
    setSpeed: vi.fn(async (_value: number) => {}),
    setFeed: vi.fn((_key: string, _value: number) => {}),
    setPA: vi.fn(async (_patch: unknown, _extruder: string) => {}),
    setCarriageMode: vi.fn(async (_carriage: string, _mode: string) => {}),
    modesFor: () => ['PRIMARY', 'COPY', 'MIRROR'], dualCarriageName: () => 'dual_carriage carriage_1',
  };
}

vi.mock('../data/use-toolhead.svelte.ts', () => ({
  withToolheadCore: async (_api: unknown, printerId: string, operation: (core: unknown) => unknown) =>
    operation(state.cores.get(printerId)),
}));
vi.mock('../../../shared/klippy-state/use-klippy-state.svelte', () => ({
  acquireKlippyState: () => ({ store: { get ready() { return state.ready; } }, release: () => {} }),
}));

/** Mirror the host's captured printer and per-ID busy result for a mounted Tools view. */
function fixture() {
  let activePrinter = 'tools-a';
  const cores = new Map([['tools-a', makeCore()], ['tools-b', makeCore()]]);
  state.cores = cores;
  state.ready = true;
  const definitions = new Map<string, ActionDefinition>();
  const listeners = new Set<() => void>();
  const printerListeners = new Set<() => void>();
  const running = new Set<string>();
  const context = (params: Readonly<MpuParams> = {}): ActionContext => ({
    printerId: activePrinter, pageId: null, viewId: 'tools-test-view', params,
  });
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const view: ActionView = {
    id: 'tools-test-view',
    state(id, params) { return { enabled: definitions.get(id)?.isEnabled?.(context(params)) === true && !running.has(id), busy: running.has(id) }; },
    async invoke(id, params) {
      const definition = definitions.get(id);
      if (!definition?.isEnabled?.(context(params))) return 'unavailable';
      if (running.has(id)) return 'busy';
      const captured = context(params);
      running.add(id); notify();
      try { await definition.execute(captured, new AbortController().signal); return 'done'; }
      catch { return 'failed'; }
      finally { running.delete(id); notify(); }
    },
  };
  const writes: Array<[string, string, unknown]> = [];
  const api = {
    get printer() { return { id: activePrinter }; },
    settingsFor: (printerId: string) => ({ set: (key: string, value: unknown) => writes.push([printerId, key, value]) }),
    actions: {
      register(definition: ActionDefinition) { definitions.set(definition.id, definition); notify(); return () => { definitions.delete(definition.id); notify(); }; },
      view: () => view, invalidate: notify,
      onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    },
    onPrinterChange(listener: () => void) { printerListeners.add(listener); return () => { printerListeners.delete(listener); }; },
  } as unknown as PluginApi;
  const off = setupToolsActions(api);
  return {
    api, definitions, cores, writes, origin: {} as Element,
    switchPrinter(id: string) { activePrinter = id; for (const listener of [...printerListeners]) listener(); },
    stop() { off(); },
  };
}

describe('Tools actions', () => {
  it('registers printer and view controls and releases them on disable', () => {
    const f = fixture();
    expect(f.definitions.get('tools-jog')?.target).toBe('printer');
    expect(f.definitions.get('tools-toggle-section')?.target).toBe('view');
    expect(f.definitions.get('tools-pick-chip')?.target).toBe('view');
    f.stop();
    expect(f.definitions.size).toBe(0);
  });

  it('keeps command and manual settings on the captured printer', async () => {
    const f = fixture();
    try {
      const command = invokeToolsPrinterAction(f.api, f.origin, 'tools-jog', { axis: 'X', distance: '10' });
      f.switchPrinter('tools-b');
      expect(await command).toBe('done');
      expect(f.cores.get('tools-a')?.jog).toHaveBeenCalledWith('X', 10, true);
      expect(f.cores.get('tools-b')?.jog).not.toHaveBeenCalled();
      const captured = { printerId: 'tools-a', pageId: null, viewId: 'tools-test-view', params: {
        key: 'manualRetractLen', value: '1.5',
      } };
      await executeToolsAction(f.api, 'tools-set-setting', captured, new AbortController().signal);
      expect(f.writes).toEqual([['tools-a', 'tools.manualRetractLen', 1.5]]);
    } finally { f.stop(); }
  });

  it('rejects unsafe or invalid operations before sending movement', async () => {
    const f = fixture();
    try {
      const ctx = { printerId: 'tools-a', pageId: null, viewId: 'tools-test-view', params: { axis: 'Y', distance: '10' } };
      await expect(executeToolsAction(f.api, 'tools-jog', ctx, new AbortController().signal)).rejects.toThrow('unhomed');
      await expect(executeToolsAction(f.api, 'tools-jog', { ...ctx, params: { axis: 'X', distance: 'NaN' } },
        new AbortController().signal)).rejects.toThrow('Invalid');
      state.ready = false;
      await expect(executeToolsAction(f.api, 'tools-home', ctx, new AbortController().signal)).rejects.toThrow('not ready');
      expect(f.cores.get('tools-a')?.jog).not.toHaveBeenCalled();
      expect(f.cores.get('tools-a')?.homeAll).not.toHaveBeenCalled();
    } finally { f.stop(); }
  });

  it('does not queue or replay a second motion while its Action is busy', async () => {
    const f = fixture();
    let finish!: () => void;
    f.cores.get('tools-a')!.homeAll.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    try {
      const first = invokeToolsPrinterAction(f.api, f.origin, 'tools-home');
      await vi.waitFor(() => expect(f.cores.get('tools-a')?.homeAll).toHaveBeenCalledTimes(1));
      expect(await invokeToolsPrinterAction(f.api, f.origin, 'tools-home')).toBe('busy');
      finish();
      expect(await first).toBe('done');
      expect(f.cores.get('tools-a')?.homeAll).toHaveBeenCalledTimes(1);
    } finally { f.stop(); }
  });

  it('retains the latest tuning value and drops pending commits on printer switch', async () => {
    const f = fixture();
    let finish!: () => void;
    f.cores.get('tools-a')!.setSpeed.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const committer = createToolsTuningCommitter(f.api, () => f.origin, () => f.api.printer.id, () => true);
    try {
      const first = committer.commit('speed', 'tools-set-speed', { value: '90' });
      await vi.waitFor(() => expect(f.cores.get('tools-a')?.setSpeed).toHaveBeenCalledTimes(1));
      const old = committer.commit('speed', 'tools-set-speed', { value: '110' });
      const latest = committer.commit('speed', 'tools-set-speed', { value: '120' });
      expect(await old).toBe('cancelled');
      finish();
      expect(await first).toBe('done');
      await vi.waitFor(() => expect(f.cores.get('tools-a')?.setSpeed).toHaveBeenCalledTimes(2));
      expect(await latest).toBe('done');
      expect(f.cores.get('tools-a')?.setSpeed).toHaveBeenLastCalledWith(120);

      let finishSecond!: () => void;
      f.cores.get('tools-a')!.setSpeed.mockImplementationOnce(() => new Promise(resolve => { finishSecond = resolve; }));
      const running = committer.commit('speed', 'tools-set-speed', { value: '130' });
      await vi.waitFor(() => expect(f.cores.get('tools-a')?.setSpeed).toHaveBeenCalledTimes(3));
      const dropped = committer.commit('speed', 'tools-set-speed', { value: '140' });
      f.switchPrinter('tools-b');
      expect(await dropped).toBe('cancelled');
      finishSecond();
      expect(await running).toBe('done');
      expect(f.cores.get('tools-a')?.setSpeed).toHaveBeenCalledTimes(3);
    } finally { committer.dispose(); f.stop(); }
  });
});

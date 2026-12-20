import { describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../../plugin-sdk/src/types';
import { createTemperatureTargetCommitter, executeTemperatureDisplay, executeTemperatureTarget } from '../actions';
import { withTemperatureCore, type TemperatureStore } from '../data/use-temperature.svelte';
import { fakeTemperatureActions } from './helpers/fake-actions';

let fixtureNumber = 0;

/** Use real Temperature cores so Action tests cover Moonraker and captured settings together. */
function fixture() {
  const printerA = `temperature-actions-${++fixtureNumber}-a`;
  const printerB = `temperature-actions-${fixtureNumber}-b`;
  let activePrinter = printerA;
  const printerListeners = new Set<() => void>();
  const writes: Array<{ printerId: string; key: string; value: unknown }> = [];
  const requests: Array<{ printerId: string; method: string; params: unknown }> = [];
  const values = new Map<string, Map<string, unknown>>();
  let gcodeRequest: (printerId: string) => Promise<unknown> = async () => ({});
  // The host gives a Fleet surface its card printer even after the active tab changes.
  const fake = fakeTemperatureActions(() => printerA);
  const api = {
    get printer() { return { id: activePrinter }; },
    settingsFor(printerId: string) {
      const settings = values.get(printerId) ?? new Map<string, unknown>();
      values.set(printerId, settings);
      return {
        get: (key: string) => settings.get(key),
        set: (key: string, value: unknown) => { settings.set(key, value); writes.push({ printerId, key, value }); },
        onChange: () => () => {},
      };
    },
    moonrakerFor(printerId: string) {
      return {
        readyState: 'open',
        async request(method: string, params: unknown) {
          requests.push({ printerId, method, params });
          if (method === 'server.info') return { klippy_state: 'ready' };
          if (method === 'server.temperature_store') return {};
          if (method === 'printer.objects.list') return {
            objects: ['extruder', 'temperature_fan chamber', 'temperature_sensor board'],
          };
          if (method === 'printer.objects.query') return { status: { configfile: { settings: {
            extruder: { min_temp: 5, max_temp: 300 },
            'temperature_fan chamber': { min_temp: 10, max_temp: 80 },
          } } } };
          if (method === 'printer.gcode.script') return gcodeRequest(printerId);
          throw new Error(`Unexpected Moonraker request: ${method}`);
        },
        subscribe: () => () => {},
        onReady: () => () => {},
        onNotify: () => () => {},
        onConnectionStatusChange: () => () => {},
      };
    },
    onPrinterChange(listener: () => void) { printerListeners.add(listener); return () => { printerListeners.delete(listener); }; },
    onPrintersChange: () => () => {},
    actions: fake.actions,
  } as unknown as PluginApi;
  const offActions = fake.setup(api);
  // The fake host only needs the Action origin token; no DOM is required here.
  const origin = {} as Element;
  return {
    api, origin, writes, requests, printerA, printerB,
    setGcodeRequest(callback: (printerId: string) => Promise<unknown>) { gcodeRequest = callback; },
    switchPrinter(printerId: string) { activePrinter = printerId; for (const listener of [...printerListeners]) listener(); },
    async core(printerId = activePrinter) {
      let core!: TemperatureStore;
      await withTemperatureCore(api, printerId, value => { core = value; });
      await vi.waitFor(() => expect(core.sensors).toHaveLength(3));
      await vi.waitFor(() => expect(core.sensors.find(sensor => sensor.name === 'extruder')?.maxTemp).toBe(300));
      return core;
    },
    stop() { offActions(); },
  };
}

describe('Temperature actions', () => {
  it('uses the captured printer and validates targets before sending G-code', async () => {
    const view = fixture();
    try {
      await view.core(view.printerA);
      await view.core(view.printerB);
      const sent = view.requests.length;
      const context = { printerId: view.printerA, pageId: null, viewId: 'test', params: {
        name: 'temperature_fan chamber', value: '40',
      } };
      view.switchPrinter(view.printerB);
      await executeTemperatureTarget(view.api, context, new AbortController().signal);
      expect(view.requests.slice(sent)).toContainEqual({
        printerId: view.printerA, method: 'printer.gcode.script',
        params: { script: 'SET_TEMPERATURE_FAN_TARGET TEMPERATURE_FAN=chamber TARGET=40' },
      });
      await expect(executeTemperatureTarget(view.api, { ...context, params: {
        name: 'extruder', value: '301',
      } }, new AbortController().signal)).rejects.toThrow('range');
      await expect(executeTemperatureTarget(view.api, { ...context, params: {
        name: 'temperature_sensor board', value: '40',
      } }, new AbortController().signal)).rejects.toThrow('unavailable');
      expect(view.requests.filter(item => item.method === 'printer.gcode.script')).toHaveLength(1);
    } finally { view.stop(); }
  });

  it('persists chip hold time before its target request and reports Moonraker failure', async () => {
    const view = fixture();
    try {
      await view.core();
      view.setGcodeRequest(async () => {
        expect(view.writes.at(-1)).toEqual({ printerId: view.printerA, key: 'temperature.holdMinutes', value: { extruder: 5 } });
        throw new Error('offline');
      });
      const context = { printerId: view.printerA, pageId: null, viewId: 'test', params: {
        name: 'extruder', value: '190', holdMinutes: '5',
      } };
      await expect(executeTemperatureTarget(view.api, context, new AbortController().signal)).rejects.toThrow('offline');
      expect(view.writes.at(-1)).toEqual({ printerId: view.printerA, key: 'temperature.holdMinutes', value: { extruder: 5 } });
      await expect(executeTemperatureTarget(view.api, { ...context, params: {
        ...context.params, holdMinutes: 'invalid',
      } }, new AbortController().signal)).rejects.toThrow('hold');
      expect(view.requests.filter(item => item.method === 'printer.gcode.script')).toHaveLength(1);
    } finally { view.stop(); }
  });

  it('routes chart, power and hold changes to a known sensor of the captured printer', async () => {
    const view = fixture();
    try {
      const core = await view.core(view.printerA);
      view.switchPrinter(view.printerB);
      const context = { printerId: view.printerA, pageId: null, viewId: 'test', params: {
        name: 'extruder', value: '8',
      } };
      const sensor = core.sensors.find(item => item.name === 'extruder')!;
      const initialChart = sensor.chartVisible;
      await executeTemperatureDisplay(view.api, context, new AbortController().signal, 'chart');
      expect(sensor.chartVisible).toBe(!initialChart);
      const initialPower = sensor.powerVisible;
      await executeTemperatureDisplay(view.api, context, new AbortController().signal, 'power');
      expect(sensor.powerVisible).toBe(!initialPower);
      await executeTemperatureDisplay(view.api, context, new AbortController().signal, 'hold');
      expect(view.writes.at(-1)).toEqual({ printerId: view.printerA, key: 'temperature.holdMinutes', value: { extruder: 8 } });
      await expect(executeTemperatureDisplay(view.api, { ...context, params: {
        name: 'temperature_sensor board', value: '8',
      } }, new AbortController().signal, 'power')).rejects.toThrow('Passive');
    } finally { view.stop(); }
  });

  it('retains the newest target per sensor while the printer Action is busy', async () => {
    const view = fixture();
    try {
      const core = await view.core();
      let finish!: () => void;
      view.setGcodeRequest(() => new Promise(resolve => { finish = () => resolve({}); }));
      const committer = createTemperatureTargetCommitter(view.api, () => view.origin,
        () => view.api.printer.id, name => core.sensors.some(item => item.name === name));
      try {
        const first = committer.commit('extruder', 180);
        await vi.waitFor(() => expect(view.requests.filter(item => item.method === 'printer.gcode.script')).toHaveLength(1));
        const older = committer.commit('extruder', 190);
        const latest = committer.commit('extruder', 200);
        expect(await older).toBe('cancelled');
        finish();
        expect(await first).toBe('done');
        await vi.waitFor(() => expect(view.requests.filter(item => item.method === 'printer.gcode.script')).toHaveLength(2));
        expect(view.requests.at(-1)?.params).toEqual({ script: 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=200' });
        finish();
        expect(await latest).toBe('done');
      } finally { committer.dispose(); }
    } finally { view.stop(); }
  });

  it('drops pending widget targets after a printer switch but keeps Fleet card commands', async () => {
    const view = fixture();
    try {
      const core = await view.core();
      const widget = createTemperatureTargetCommitter(view.api, () => view.origin,
        () => view.api.printer.id, name => core.sensors.some(item => item.name === name));
      const fleet = createTemperatureTargetCommitter(view.api, () => view.origin,
        () => view.printerA, name => core.sensors.some(item => item.name === name));
      try {
        let finish!: () => void;
        view.setGcodeRequest(() => new Promise(resolve => { finish = () => resolve({}); }));
        const running = widget.commit('extruder', 180);
        await vi.waitFor(() => expect(view.requests.filter(item => item.method === 'printer.gcode.script')).toHaveLength(1));
        const dropped = widget.commit('extruder', 190);
        const fixed = fleet.commit('temperature_fan chamber', 40);
        view.switchPrinter(view.printerB);
        expect(await dropped).toBe('cancelled');
        finish();
        expect(await running).toBe('done');
        await vi.waitFor(() => expect(view.requests.filter(item => item.method === 'printer.gcode.script')).toHaveLength(2));
        expect(view.requests.at(-1)).toMatchObject({ printerId: view.printerA });
        finish();
        expect(await fixed).toBe('done');
      } finally { widget.dispose(); fleet.dispose(); }
    } finally { view.stop(); }
  });
});

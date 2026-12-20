import { describe, expect, it, vi } from 'vitest';

import type { ActionContext, PluginApi } from '../../../../plugin-sdk/src/types';
import { executeOutputValue } from '../actions';
import { withOutputsCore, type OutputsStore } from '../data/use-outputs.svelte';

/** Use the real output core so configuration and command validation stay connected. */
function fixture() {
  let activeId = 'outputs-target';
  let fail = false;
  const scripts: string[] = [];
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'printer.objects.list') return { objects: [
      'fan', 'fan_generic chamber', 'output_pin light', 'output_pin pwm', 'heater_fan hotend',
    ] };
    if (method === 'printer.objects.query' && 'configfile' in (params?.objects as object)) {
      return { status: { configfile: { settings: {
        'fan_generic chamber': {},
        'output_pin light': {},
        'output_pin pwm': { pwm: true, scale: 2.5 },
      } } } };
    }
    if (method === 'printer.objects.query') return { status: {
      fan: { speed: 0 }, 'fan_generic chamber': { speed: 0 },
      'output_pin light': { value: 0 }, 'output_pin pwm': { value: 0 },
      'heater_fan hotend': { speed: 0 },
    } };
    if (method === 'printer.gcode.script') {
      if (fail) throw new Error('Rejected output command');
      scripts.push(String(params?.script));
    }
    return {};
  });
  const handle = { request, subscribe: () => () => {}, onReady: () => () => {}, onNotify: () => () => {} };
  const moonrakerFor = vi.fn((id: string) => {
    if (id !== 'outputs-target') throw new Error('Command changed printer');
    return handle;
  });
  const api = {
    get printer() { return { id: activeId }; },
    moonrakerFor, onPrinterChange: () => () => {}, onPrintersChange: () => () => {},
  } as unknown as PluginApi;
  let store: OutputsStore | null = null;
  const ready = withOutputsCore(api, 'outputs-target', core => { store = core; });
  const context = (id: string, value: string): ActionContext => ({
    printerId: 'outputs-target', viewId: 'outputs-view', pageId: null, params: { id, value },
  });
  return {
    api, ready, request, scripts, moonrakerFor, context,
    get store() { return store; },
    changeActive() { activeId = 'another-printer'; },
    fail() { fail = true; },
  };
}

describe('Outputs printer commands', () => {
  it('uses the captured printer and documented fan, digital and scaled PWM ranges', async () => {
    const f = fixture();
    await f.ready;
    await vi.waitFor(() => expect(f.store?.items).toHaveLength(5));
    const digital = f.store!.items.find(item => item.id === 'output_pin light')!;
    const pwm = f.store!.items.find(item => item.id === 'output_pin pwm')!;
    expect([digital.pwm, digital.min, digital.max, digital.step]).toEqual([false, 0, 1, 1]);
    expect([pwm.pwm, pwm.min, pwm.max, pwm.step]).toEqual([true, 0, 2.5, 0.025]);
    f.changeActive();
    const signal = new AbortController().signal;
    await executeOutputValue(f.api, f.context('fan', '0.5'), signal);
    await executeOutputValue(f.api, f.context('fan', '0'), signal);
    await executeOutputValue(f.api, f.context('fan_generic chamber', '0.3'), signal);
    await executeOutputValue(f.api, f.context('output_pin light', '1'), signal);
    await executeOutputValue(f.api, f.context('output_pin pwm', '2.5'), signal);
    expect(f.scripts).toEqual([
      'M106 S128', 'M107', 'SET_FAN_SPEED FAN=chamber SPEED=0.3',
      'SET_PIN PIN=light VALUE=1', 'SET_PIN PIN=pwm VALUE=2.5',
    ]);
    expect(f.moonrakerFor).toHaveBeenCalledWith('outputs-target');

    for (const [id, value] of [
      ['output_pin light', '0.5'], ['output_pin pwm', '3'],
      ['heater_fan hotend', '0.4'], ['missing', '1'], ['fan', 'NaN'],
    ] as const) {
      await expect(executeOutputValue(f.api, f.context(id, value), signal)).rejects.toThrow();
    }
    const aborted = new AbortController();
    aborted.abort();
    await executeOutputValue(f.api, f.context('fan', '1'), aborted.signal);
    expect(f.scripts).toHaveLength(5);
    f.fail();
    await expect(executeOutputValue(f.api, f.context('fan', '1'), signal))
      .rejects.toThrow('Rejected output command');
  });
});

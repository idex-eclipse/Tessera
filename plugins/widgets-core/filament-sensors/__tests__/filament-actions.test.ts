import { describe, expect, it, vi } from 'vitest';

import type { ActionContext, PluginApi } from '../../../../plugin-sdk/src/types';
import { resetFilamentWidth, setFilamentEnabled, setFilamentFlowCompensation } from '../actions';
import type { FilamentSensor } from '../data/use-filament.svelte';

const sensors: FilamentSensor[] = [
  { id: 'filament_switch_sensor runout', kind: 'switch', name: 'runout' },
  { id: 'filament_motion_sensor encoder', kind: 'motion', name: 'encoder' },
  { id: 'hall_filament_width_sensor', kind: 'hall', name: 'hall_filament_width_sensor' },
];

/** Use the Action's printer and string selection rather than a mutable active tab. */
function context(sensorId: string, value: string): ActionContext {
  return { printerId: 'target', pageId: null, viewId: 'filament-view', params: { sensorId, value } };
}

describe('Filament printer actions', () => {
  it('sends the documented commands to the captured printer', async () => {
    const request = vi.fn(async (_method: string, _params: Record<string, unknown>) => {});
    const moonrakerFor = vi.fn(() => ({ request }));
    const api = { printer: { id: 'other' }, moonrakerFor } as unknown as PluginApi;
    const signal = new AbortController().signal;

    await setFilamentEnabled(api, context(sensors[0]!.id, 'false'), signal, sensors);
    await setFilamentEnabled(api, context(sensors[1]!.id, 'true'), signal, sensors);
    await setFilamentEnabled(api, context(sensors[2]!.id, 'false'), signal, sensors);
    await setFilamentFlowCompensation(api, context(sensors[2]!.id, 'true'), signal);
    await resetFilamentWidth(api, context(sensors[2]!.id, ''), signal);

    expect(moonrakerFor).toHaveBeenCalledTimes(5);
    expect(moonrakerFor).toHaveBeenCalledWith('target');
    expect(request.mock.calls.map((call) => call[1])).toEqual([
      { script: 'SET_FILAMENT_SENSOR SENSOR=runout ENABLE=0' },
      { script: 'SET_FILAMENT_SENSOR SENSOR=encoder ENABLE=1' },
      { script: 'DISABLE_FILAMENT_WIDTH_SENSOR' },
      { script: 'ENABLE_FILAMENT_WIDTH_SENSOR FLOW_COMPENSATION=1' },
      { script: 'RESET_FILAMENT_WIDTH_SENSOR' },
    ]);
  });

  it('does not send a stale, invalid or cancelled selection', async () => {
    const request = vi.fn(async () => {});
    const api = { moonrakerFor: () => ({ request }) } as unknown as PluginApi;
    const active = new AbortController().signal;
    const cancelled = new AbortController();
    cancelled.abort();
    await setFilamentEnabled(api, context('missing', 'true'), active, sensors);
    await setFilamentEnabled(api, context(sensors[0]!.id, 'invalid'), active, sensors);
    await setFilamentEnabled(api, context(sensors[0]!.id, 'true'), cancelled.signal, sensors);
    await setFilamentFlowCompensation(api, context(sensors[0]!.id, 'true'), active);
    await resetFilamentWidth(api, context(sensors[0]!.id, ''), active);
    expect(request).not.toHaveBeenCalled();
  });

  it('returns a rejected Moonraker request to the Action host', async () => {
    const failure = new Error('Klipper rejected the command');
    const api = { moonrakerFor: () => ({ request: () => Promise.reject(failure) }) } as unknown as PluginApi;
    await expect(setFilamentEnabled(api, context(sensors[0]!.id, 'true'), new AbortController().signal, sensors))
      .rejects.toBe(failure);
  });
});

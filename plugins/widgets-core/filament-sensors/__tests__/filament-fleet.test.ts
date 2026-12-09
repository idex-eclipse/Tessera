import { describe, expect, it } from 'vitest';

import { filamentFleetTags } from '../data/filament-fleet.ts';
import type { FilamentSensor, FilamentState } from '../data/use-filament.svelte.ts';

const SENSORS: FilamentSensor[] = [
  { id: 'filament_switch_sensor first', kind: 'switch', name: 'first' },
  { id: 'filament_motion_sensor second', kind: 'motion', name: 'second' },
];

/** Supplies the Klipper fields used by Fleet while keeping unrelated readings neutral. */
function state(enabled: boolean, detected: boolean): FilamentState {
  return { enabled, detected, isActive: false, flowComp: false, diameter: null, raw: null };
}

describe('filament Fleet filters', () => {
  it('shows disabled and missing conditions across sensors even while idle', () => {
    const states = {
      [SENSORS[0]!.id]: state(false, false),
      [SENSORS[1]!.id]: state(true, false),
    };
    expect(filamentFleetTags(true, SENSORS, states).map((tag) => tag.id)).toEqual([
      'filament-sensor-disabled', 'filament-not-detected',
    ]);
    expect(filamentFleetTags(true, SENSORS, { ...states, [SENSORS[1]!.id]: state(true, true) })
      .map((tag) => tag.id)).toEqual(['filament-sensor-disabled']);
  });

  it('does not mistake a disabled or unavailable sensor for a confirmed filament loss', () => {
    const states = { [SENSORS[0]!.id]: state(false, false) };
    expect(filamentFleetTags(true, SENSORS, states).map((tag) => tag.id)).toEqual([
      'filament-sensor-disabled',
    ]);
    expect(filamentFleetTags(false, SENSORS, states)).toEqual([]);
    expect(filamentFleetTags(true, SENSORS, {})).toEqual([]);
  });
});

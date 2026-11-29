import type { FleetTag } from '../../../../plugin-sdk/src/types.ts';
import type { FilamentSensor, FilamentState } from './use-filament.svelte.ts';

const DISABLED: FleetTag = {
  id: 'filament-sensor-disabled',
  labelKey: 'fleet.filament.sensorDisabled',
  icon: 'warning',
  order: 31,
};
const MISSING: FleetTag = {
  id: 'filament-not-detected',
  labelKey: 'fleet.filament.notDetected',
  icon: 'warning',
  order: 32,
};

/**
 * Summarizes current sensor readings as printer-level Fleet tags.
 * @param ready Whether Klipper can currently confirm sensor status.
 * @param sensors Configured sensors for this printer.
 * @param states Latest status values keyed by sensor object ID.
 * @returns At most one tag for each condition, independent of print state.
 */
export function filamentFleetTags(
  ready: boolean,
  sensors: readonly FilamentSensor[],
  states: Readonly<Record<string, FilamentState>>,
): FleetTag[] {
  if (!ready) return [];
  let disabled = false;
  let missing = false;
  for (const sensor of sensors) {
    const state = states[sensor.id];
    if (!state) continue;
    if (!state.enabled) disabled = true;
    else if (!state.detected) missing = true;
    if (disabled && missing) break;
  }
  return [
    ...(disabled ? [DISABLED] : []),
    ...(missing ? [MISSING] : []),
  ];
}

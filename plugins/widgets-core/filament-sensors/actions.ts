import type { ActionContext, PluginApi } from '../../../plugin-sdk/src/types';
import { createWidgetActionSet } from '../action-controls';
import type { FilamentSensor } from './data/use-filament.svelte';

/** Printer commands and local chip controls share IDs across every Filament surface. */
const commands = {
  'filament-toggle-enabled': { title: 'widgets.filament.enable', target: 'printer' },
  'filament-set-flow-compensation': { title: 'widgets.filament.flowComp', target: 'printer' },
  'filament-reset-width': { title: 'widgets.filament.reset', target: 'printer' },
  'filament-open-chip': { title: 'widgets.filament.chipSection', target: 'view' },
  'filament-close-chip': { title: 'widgets.filament.chipSection', target: 'view' },
  'filament-pick-chip': { title: 'widgets.filament.chipSection', target: 'view' },
  'filament-toggle-picker-section': { title: 'widgets.filament.chipSection', target: 'view' },
} as const;

/** Local Action ID for the Filament Sensors feature. */
export type FilamentActionId = keyof typeof commands;
const filament = createWidgetActionSet(commands, 'Filament');

/** Register Filament commands once for this Core Widgets generation.
 * @param api The owning Core Widgets API.
 * @returns A disposer for the feature's Action registrations.
 */
export const setupFilamentActions = filament.setup;
/** Invoke a mounted Filament pointer or keyboard control.
 * @returns The host Action result.
 */
export const invokeFilamentAction = filament.invoke;
/** Bind Filament buttons and checkboxes to their Action availability.
 * @returns Svelte actions for buttons and checkbox changes.
 */
export const filamentControls = filament.controls;

/** Send a documented Klipper command to the printer captured by the Action. */
async function script(api: PluginApi, context: ActionContext, signal: AbortSignal, command: string): Promise<void> {
  if (!context.printerId || signal.aborted) return;
  await api.moonrakerFor(context.printerId).request('printer.gcode.script', { script: command });
}

/** Change a sensor's enabled state using its configured Klipper name.
 * @param api The owning Core Widgets API.
 * @param context Captured printer, sensor ID and checkbox value.
 * @param signal Action cancellation signal.
 * @param sensors The current sensor list of the originating view.
 * @returns When Moonraker acknowledges the command.
 */
export async function setFilamentEnabled(
  api: PluginApi, context: ActionContext, signal: AbortSignal, sensors: readonly FilamentSensor[],
): Promise<void> {
  const sensor = sensors.find(item => item.id === context.params.sensorId);
  const value = context.params.value;
  if (!sensor || (value !== 'true' && value !== 'false')) return;
  const enabled = value === 'true';
  // Hall width sensors use their own Klipper commands; switch and motion sensors share SET_FILAMENT_SENSOR.
  const command = sensor.kind === 'hall'
    ? enabled ? 'ENABLE_FILAMENT_WIDTH_SENSOR' : 'DISABLE_FILAMENT_WIDTH_SENSOR'
    : `SET_FILAMENT_SENSOR SENSOR=${sensor.name} ENABLE=${enabled ? 1 : 0}`;
  await script(api, context, signal, command);
}

/** Set Hall width compensation with the existing Klipper command.
 * @param api The owning Core Widgets API.
 * @param context Captured printer and checkbox value.
 * @param signal Action cancellation signal.
 * @returns When Moonraker acknowledges the command.
 */
export async function setFilamentFlowCompensation(api: PluginApi, context: ActionContext, signal: AbortSignal): Promise<void> {
  if (context.params.sensorId !== 'hall_filament_width_sensor') return;
  if (context.params.value !== 'true' && context.params.value !== 'false') return;
  await script(api, context, signal, `ENABLE_FILAMENT_WIDTH_SENSOR FLOW_COMPENSATION=${context.params.value === 'true' ? 1 : 0}`);
}

/** Clear Hall width readings without changing the selected printer.
 * @param api The owning Core Widgets API.
 * @param context Captured printer and Hall sensor ID.
 * @param signal Action cancellation signal.
 * @returns When Moonraker acknowledges the command.
 */
export async function resetFilamentWidth(api: PluginApi, context: ActionContext, signal: AbortSignal): Promise<void> {
  if (context.params.sensorId !== 'hall_filament_width_sensor') return;
  await script(api, context, signal, 'RESET_FILAMENT_WIDTH_SENSOR');
}

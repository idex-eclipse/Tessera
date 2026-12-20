import type { ActionContext, ActionResult, PluginApi } from '../../../plugin-sdk/src/types';
import { createWidgetActionSet } from '../action-controls';
import type { UiActionBridge } from '../../shared/action-controls';
import { parseHoldMinutes } from './lib/hold-timer';
import { withTemperatureCore } from './data/use-temperature.svelte';

/** Temperature commands and local controls share one owner registration. */
const commands = {
  'temperature-set-target': { title: 'widgets.temperature.target', target: 'printer' },
  'temperature-set-hold': { title: 'widgets.temperature.heaterTime', target: 'printer' },
  'temperature-toggle-chart': { title: 'widgets.temperature.toggleSeries', target: 'printer' },
  'temperature-toggle-power': { title: 'widgets.temperature.togglePower', target: 'printer' },
  'temperature-set-view': { title: 'widgets.temperature.view', target: 'printer' },
  'temperature-toggle-column': { title: 'widgets.temperature.columns', target: 'printer' },
  'temperature-toggle-settings': { title: 'widgets.temperature.settings', target: 'view' },
  'temperature-close-settings': { title: 'common.close', target: 'view' },
  'temperature-help-open': { title: 'widgets.temperature.help.Title', target: 'view' },
  'temperature-help-close': { title: 'widgets.temperature.help.Title', target: 'view' },
  'temperature-toggle-sensor': { title: 'widgets.temperature.sensor', target: 'view' },
  'temperature-close-sensor': { title: 'common.close', target: 'view' },
  'temperature-open-chip': { title: 'widgets.temperature.title', target: 'view' },
  'temperature-close-chip': { title: 'common.close', target: 'view' },
  'temperature-pick-chip': { title: 'widgets.temperature.title', target: 'view' },
  'temperature-toggle-picker-section': { title: 'widgets.temperature.title', target: 'view' },
} as const;

/** Stable Action ID for a built-in Temperature control. */
export type TemperatureActionId = keyof typeof commands;
/** Per-printer sensor display operations. */
export type TemperatureDisplayOperation = 'chart' | 'power' | 'hold';
const temperature = createWidgetActionSet(commands, 'Temperature');

/** Register Temperature actions before its surfaces mount.
 * @param api The owning Core Widgets API.
 * @returns A disposer for every Temperature Action.
 */
export const setupTemperatureActions = temperature.setup;
/** Invoke a Temperature control from its mounted surface.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin for the host view.
 * @param id Stable Temperature Action ID.
 * @param run Callback bound to that surface.
 * @param params Captured string selection and values.
 * @param enabled Optional availability check.
 * @returns The host Action result.
 */
export const invokeTemperatureAction = temperature.invoke;
/** Bind Temperature buttons and checkboxes to host availability.
 * @param api The owning Core Widgets API.
 * @returns Svelte actions for mounted controls.
 */
export const temperatureControls = temperature.controls;

/** Route controls inside shared menus through Temperature-owned Actions.
 * @param api The owning Core Widgets API.
 * @param ids Shared control names mapped to Temperature Action IDs.
 * @returns The shared component Action bridge.
 */
export function temperatureActionBridge(api: PluginApi, ids: Readonly<Record<string, TemperatureActionId>>): UiActionBridge {
  return { invoke: (element, id, run, params) => {
    const action = ids[id];
    if (!action) throw new Error(`Unknown Temperature shared action: ${id}`);
    return invokeTemperatureAction(api, element, action,
      (context, signal) => run(context, signal), { ...params }).then(() => {});
  } };
}

/** Apply a validated target, with an optional chip hold duration, to the captured printer.
 * @param api The owning Core Widgets API.
 * @param context Host-captured printer, sensor and target.
 * @param signal Action cancellation signal.
 * @returns Moonraker request completion.
 */
export async function executeTemperatureTarget(api: PluginApi, context: ActionContext, signal: AbortSignal): Promise<void> {
  if (!context.printerId || signal.aborted) return;
  const { name = '', value = '', holdMinutes } = context.params;
  if (!value.trim()) throw new Error('Temperature target is missing');
  const target = Number(value);
  await withTemperatureCore(api, context.printerId, async core => {
    const sensor = core.sensors.find(item => item.name === name);
    if (!sensor || sensor.kind === 'sensor' || core.klippyState !== 'ready' || !core.connected) {
      throw new Error('Temperature sensor is unavailable');
    }
    if (!Number.isFinite(target) || target < 0 || target !== 0 &&
      (sensor.minTemp !== null && target < sensor.minTemp || sensor.maxTemp !== null && target > sensor.maxTemp)) {
      throw new Error('Temperature target is outside its configured range');
    }
    if (holdMinutes !== undefined) {
      const minutes = parseHoldMinutes(holdMinutes);
      if (sensor.kind !== 'heater' || minutes === null) throw new Error('Invalid heater hold duration');
      if (signal.aborted) return;
      if (minutes !== (core.holdMinutes[name] ?? 0)) core.setHoldMinutes(name, minutes);
    }
    await core.setTarget(name, target, signal);
  });
}

/** Change one captured printer's chart visibility or heater hold duration.
 * @param api The owning Core Widgets API.
 * @param context Captured printer and sensor selection.
 * @param signal Action cancellation signal.
 * @param operation Requested display or hold operation.
 * @returns When the setting or local core change is complete.
 */
export async function executeTemperatureDisplay(
  api: PluginApi, context: ActionContext, signal: AbortSignal, operation: TemperatureDisplayOperation,
): Promise<void> {
  if (!context.printerId || signal.aborted) return;
  await withTemperatureCore(api, context.printerId, core => {
    if (signal.aborted) return;
    const name = context.params.name ?? '';
    const sensor = core.sensors.find(item => item.name === name);
    if (!sensor || core.klippyState !== 'ready') throw new Error('Temperature sensor is unavailable');
    if (operation === 'chart') core.toggleChart(name);
    else if (operation === 'power') {
      if (sensor.kind === 'sensor') throw new Error('Passive sensor has no power series');
      core.togglePower(name);
    } else {
      if (sensor.kind !== 'heater') throw new Error('Only heaters support hold time');
      const minutes = parseHoldMinutes(context.params.value);
      if (minutes === null) throw new Error('Invalid heater hold duration');
      core.setHoldMinutes(name, minutes);
    }
  });
}

/** Retain the newest target per sensor while the Action is busy on this printer.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin for the command.
 * @param printer Printer of this surface; Fleet panels keep their fixed card printer.
 * @param enabled Whether this sensor can currently accept a target.
 * @param onError Optional local error presentation before the host reports failure.
 * @returns A commit method and lifecycle cleanup.
 */
export function createTemperatureTargetCommitter(
  api: PluginApi, element: () => Element | null, printer: () => string,
  enabled: (name: string) => boolean, onError?: (error: unknown, name: string) => void,
) {
  type Pending = { target: number; holdMinutes?: number; printerId: string; resolve: (result: ActionResult) => void };
  const pending = new Map<string, Pending>();
  let running = false;
  let disposed = false;
  let retryOff: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let currentPrinter = printer();

  /** The fallback covers a reservation released before its change listener is attached. */
  function clearRetry(): void {
    retryOff?.();
    retryOff = null;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  }
  function retryWhenFree(): void {
    if (retryOff || disposed) return;
    const retry = () => { clearRetry(); queueMicrotask(() => { void drain(); }); };
    retryOff = api.actions.onChange(retry);
    retryTimer = setTimeout(retry, 100);
  }
  async function drain(): Promise<void> {
    if (running || disposed || retryOff) return;
    running = true;
    try {
      while (pending.size && !disposed) {
        const [name, next] = pending.entries().next().value as [string, Pending];
        pending.delete(name);
        if (next.printerId !== printer() || !enabled(name)) { next.resolve('unavailable'); continue; }
        const result = await invokeTemperatureAction(api, element(), 'temperature-set-target',
          async (context, signal) => {
            try { await executeTemperatureTarget(api, context, signal); }
            catch (error) { onError?.(error, name); throw error; }
          },
          { name, value: String(next.target), ...(next.holdMinutes === undefined ? {} : { holdMinutes: String(next.holdMinutes) }) },
          context => context.params.name === name && next.printerId === printer() && enabled(name));
        if (result === 'busy' && !disposed) {
          if (pending.has(name)) next.resolve('cancelled');
          else pending.set(name, next);
          retryWhenFree();
          break;
        }
        next.resolve(result);
      }
    } finally { running = false; }
  }
  function drop(): void {
    clearRetry();
    for (const next of pending.values()) next.resolve('cancelled');
    pending.clear();
  }
  const offPrinter = api.onPrinterChange(() => {
    // An active-tab change does not cancel a Fleet panel bound to its own printer.
    const next = printer();
    if (next !== currentPrinter) { currentPrinter = next; drop(); }
  });
  return {
    /** Queue a target, optionally paired with the chip's deferred hold duration. */
    commit(name: string, target: number, holdMinutes?: number): Promise<ActionResult> {
      if (disposed || !enabled(name)) return Promise.resolve('unavailable');
      return new Promise(resolve => {
        pending.get(name)?.resolve('cancelled');
        pending.set(name, { target, holdMinutes, printerId: printer(), resolve });
        void drain();
      });
    },
    /** Drop delayed values and subscriptions on unmount. */
    dispose(): void { disposed = true; drop(); offPrinter(); },
  };
}

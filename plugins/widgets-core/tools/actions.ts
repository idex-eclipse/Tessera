import type { ActionContext, ActionResult, MpuParams, PluginApi } from '../../../plugin-sdk/src/types';
import { createWidgetActionSet } from '../action-controls';
import type { UiActionBridge } from '../../shared/action-controls';
import { acquireKlippyState } from '../../shared/klippy-state/use-klippy-state.svelte';
import { withToolheadCore, type ToolheadStore } from './data/use-toolhead.svelte';

/** Tools commands share one owner while each operation keeps its own host reservation. */
const commands = {
  'tools-jog': { title: 'widgets.tools.title', target: 'printer' },
  'tools-move-to': { title: 'widgets.tools.title', target: 'printer' },
  'tools-force-move-stepper': { title: 'widgets.tools.forceMove', target: 'printer' },
  'tools-home': { title: 'widgets.tools.home', target: 'printer' },
  'tools-level': { title: 'widgets.tools.title', target: 'printer' },
  'tools-motors-off': { title: 'widgets.tools.motorsOff', target: 'printer' },
  'tools-select-tool': { title: 'widgets.tools.title', target: 'printer' },
  'tools-select-extruder': { title: 'widgets.tools.extrude', target: 'printer' },
  'tools-set-carriage-mode': { title: 'widgets.tools.dcMode', target: 'printer' },
  'tools-manual-extrude': { title: 'widgets.tools.extrude', target: 'printer' },
  'tools-set-speed': { title: 'widgets.tools.speed', target: 'printer' },
  'tools-set-flow': { title: 'widgets.tools.flow', target: 'printer' },
  'tools-set-pa': { title: 'widgets.tools.pa', target: 'printer' },
  'tools-set-retraction': { title: 'widgets.tools.retraction', target: 'printer' },
  'tools-set-setting': { title: 'widgets.tools.settings', target: 'printer' },
  'tools-force-move': { title: 'widgets.tools.forceMove', target: 'printer' },
  'tools-toggle-menu': { title: 'widgets.tools.settings', target: 'view' },
  'tools-close-menu': { title: 'common.close', target: 'view' },
  'tools-help-open': { title: 'widgets.tools.help.Title', target: 'view' },
  'tools-help-close': { title: 'widgets.tools.help.Title', target: 'view' },
  'tools-open-force-confirm': { title: 'widgets.tools.forceMove', target: 'view' },
  'tools-close-force-confirm': { title: 'common.cancel', target: 'view' },
  'tools-select-step': { title: 'widgets.tools.steps', target: 'view' },
  'tools-toggle-section': { title: 'widgets.tools.title', target: 'view' },
  'tools-open-carriage-menu': { title: 'widgets.tools.dcMode', target: 'view' },
  'tools-close-carriage-menu': { title: 'common.close', target: 'view' },
  'tools-show-spool-tip': { title: 'widgets.tools.title', target: 'printer' },
  'tools-hide-spool-tip': { title: 'common.close', target: 'view' },
  'tools-open-chip': { title: 'widgets.tools.tuning.chipSection', target: 'view' },
  'tools-close-chip': { title: 'common.close', target: 'view' },
  'tools-reset-chip': { title: 'widgets.tools.tuning.reset', target: 'view' },
  'tools-pick-chip': { title: 'widgets.tools.tuning.chipSection', target: 'view' },
  'tools-toggle-picker-section': { title: 'widgets.tools.tuning.chipSection', target: 'view' },
} as const;

/** Stable Action ID for a built-in Tools control. */
export type ToolsActionId = keyof typeof commands;
/** Printer command IDs are the operations validated by the Tools executor. */
export type ToolsPrinterActionId = {
  [Id in ToolsActionId]: typeof commands[Id]['target'] extends 'printer' ? Id : never
}[ToolsActionId];
const tools = createWidgetActionSet(commands, 'Tools');

/** Register Tools actions before its surfaces mount.
 * @param api The owning Core Widgets API.
 * @returns A disposer for every Tools Action.
 */
export const setupToolsActions = tools.setup;
/** Invoke a Tools view control in its mounted host surface.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin.
 * @param id Stable Tools Action ID.
 * @param run Surface callback.
 * @param params Captured string parameters.
 * @param enabled Optional availability check.
 * @returns The host Action result.
 */
export const invokeToolsAction = tools.invoke;
/** Bind Tools controls to host Action availability.
 * @param api The owning Core Widgets API.
 * @returns Svelte actions for buttons and inputs.
 */
export const toolsControls = tools.controls;

/** Route shared help and confirmation controls through Tools-owned Actions.
 * @param api The owning Core Widgets API.
 * @param ids Shared control names mapped to Tools Action IDs.
 * @returns The shared component Action bridge.
 */
export function toolsActionBridge(api: PluginApi, ids: Readonly<Record<string, ToolsActionId>>): UiActionBridge {
  return { invoke: (element, id, run, params) => {
    const action = ids[id];
    if (!action) throw new Error(`Unknown Tools shared action: ${id}`);
    return invokeToolsAction(api, element, action, (context, signal) => run(context, signal), { ...params }).then(() => {});
  } };
}

/** Numeric command parameters must be finite and within the displayed control's range. */
function numberParam(context: ActionContext, key: string, min = -Infinity, max = Infinity): number {
  const raw = context.params[key];
  if (raw === undefined || raw.trim() === '') throw new Error(`Missing Tools ${key}`);
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`Invalid Tools ${key}`);
  return value;
}

/** An axis is accepted only from the widget's fixed XYZ controls. */
function axisParam(context: ActionContext): 'X' | 'Y' | 'Z' {
  const axis = context.params.axis;
  if (axis !== 'X' && axis !== 'Y' && axis !== 'Z') throw new Error('Invalid Tools axis');
  return axis;
}

/** Dispatch one validated command against the printer captured by the host.
 * @param api The owning Core Widgets API.
 * @param id Stable printer Action ID.
 * @param context Captured printer and command values.
 * @param signal Action cancellation signal.
 * @returns Completion of the guarded Moonraker request or settings write.
 */
export async function executeToolsAction(
  api: PluginApi, id: ToolsPrinterActionId, context: ActionContext, signal: AbortSignal,
): Promise<void> {
  if (!context.printerId || signal.aborted) return;
  // Display preferences remain editable while Klippy is down; motion never does.
  const requiresReady = id !== 'tools-set-setting' &&
    !(id === 'tools-force-move' && context.params.value === 'false');
  const hold = requiresReady ? acquireKlippyState(api, context.printerId) : null;
  try {
    if (hold && !hold.store.ready) throw new Error('Klippy is not ready');
    await withToolheadCore(api, context.printerId, async core => {
      if (signal.aborted) return;
      if (requiresReady && !core.meta.ready) throw new Error('Tools configuration is unavailable');
      await dispatch(api, core, context, id);
    });
  } finally { hold?.release(); }
}

/** Keep all command validation beside the captured core instead of a changing active tab. */
async function dispatch(api: PluginApi, core: ToolheadStore, context: ActionContext, id: ToolsPrinterActionId): Promise<void> {
  const p = context.params;
  switch (id) {
    case 'tools-jog': {
      const dist = numberParam(context, 'distance');
      if (dist === 0 || core.forceMove) throw new Error('Jog is unavailable');
      if (p.axis === 'direct') {
        if (!core.isDirectActive || !core.directHomed) throw new Error('Direct axis is unavailable');
        await core.jogDirect(dist);
      } else {
        const axis = axisParam(context);
        if (!core.homed(axis)) throw new Error('Axis is unhomed');
        await core.jog(axis, dist, p.invert !== 'false');
      }
      return;
    }
    case 'tools-move-to': {
      const value = numberParam(context, 'value');
      if (core.forceMove || core.th.printState !== 'standby') throw new Error('Coordinate move is unavailable');
      if (p.axis === 'direct') {
        if (!core.isDirectActive || !core.directHomed) throw new Error('Direct axis is unavailable');
        await core.moveToDirect(value);
      } else {
        const axis = axisParam(context);
        if (!core.homed(axis)) throw new Error('Axis is unhomed');
        await core.moveTo(axis, value);
      }
      return;
    }
    case 'tools-force-move-stepper': {
      const distance = numberParam(context, 'distance');
      const stepper = p.stepper ?? '';
      if (!core.forceMove || !core.meta.steppers.includes(stepper) || distance === 0) throw new Error('Force Move is unavailable');
      await core.forceMoveStepper(stepper, distance);
      return;
    }
    case 'tools-home': {
      const axes = p.axes ?? '';
      if (axes === '') await core.homeAll();
      else if (['X', 'Y', 'Z', 'X Y'].includes(axes)) await core.homeAxes(axes);
      else throw new Error('Invalid homing axes');
      return;
    }
    case 'tools-level': {
      if (core.forceMove) throw new Error('Leveling is unavailable during Force Move');
      if (p.kind === 'qgl' && core.hasQgl) await core.qgl();
      else if (p.kind === 'z-tilt' && core.hasZTilt) await core.zTiltAdjust();
      else throw new Error('Leveling is unavailable');
      return;
    }
    case 'tools-motors-off': await core.motorsOff(); return;
    case 'tools-select-tool': {
      const tool = p.tool ?? '';
      if (!core.meta.tools.includes(tool)) throw new Error('Tool is unavailable');
      await core.runTool(tool);
      return;
    }
    case 'tools-select-extruder': {
      const extruder = p.extruder ?? '';
      if (!core.meta.extruders.includes(extruder)) throw new Error('Extruder is unavailable');
      await core.activateExtruder(extruder);
      return;
    }
    case 'tools-set-carriage-mode': {
      const carriage = p.carriage ?? '';
      const mode = p.mode ?? '';
      if (!core.meta.hasDualCarriage || !(carriage in core.th.dcModes) ||
        core.th.printState === 'printing' || core.th.printState === 'paused') throw new Error('Carriage is unavailable');
      if (mode === 'DIRECT') {
        if (!core.ui.directMode || carriage !== core.dualCarriageName()) throw new Error('DIRECT is unavailable');
        await core.setCarriageDirect(carriage, true);
      } else if (mode === 'PRIMARY' || mode === 'COPY' || mode === 'MIRROR') {
        if (!core.modesFor(carriage).includes(mode)) throw new Error('Carriage mode is unavailable');
        await core.setCarriageMode(carriage, mode);
      } else throw new Error('Invalid carriage mode');
      return;
    }
    case 'tools-manual-extrude': {
      const direction = p.direction === '1' ? 1 : p.direction === '-1' ? -1 : null;
      if (!direction || core.coldBlocked() || !core.meta.extruders.includes(core.th.activeExtruder)) throw new Error('Manual extrusion is unavailable');
      await core.extrude(direction);
      return;
    }
    case 'tools-set-speed': await core.setSpeed(numberParam(context, 'value', 1, 200)); return;
    case 'tools-set-flow': await core.setFlow(numberParam(context, 'value', 1, 200)); return;
    case 'tools-set-pa': {
      const extruder = p.extruder ?? '';
      if (!core.meta.extruders.includes(extruder)) throw new Error('Pressure Advance extruder is unavailable');
      const patch: { advance?: number; smooth?: number } = {};
      if (p.advance !== undefined) patch.advance = numberParam(context, 'advance', 0, 2);
      if (p.smooth !== undefined) patch.smooth = numberParam(context, 'smooth', 0, 0.2);
      if (!Object.keys(patch).length) throw new Error('Pressure Advance value is missing');
      await core.setPA(patch, extruder);
      return;
    }
    case 'tools-set-retraction': {
      if (!core.meta.hasRetraction) throw new Error('Firmware retraction is unavailable');
      const patch: { length?: number; speed?: number; extra?: number; unspeed?: number } = {};
      if (p.length !== undefined) patch.length = numberParam(context, 'length', 0);
      if (p.speed !== undefined) patch.speed = numberParam(context, 'speed', 0);
      if (p.extra !== undefined) patch.extra = numberParam(context, 'extra');
      if (p.unspeed !== undefined) patch.unspeed = numberParam(context, 'unspeed', 0);
      if (!Object.keys(patch).length) throw new Error('Retraction value is missing');
      await core.setRetraction(patch);
      return;
    }
    case 'tools-set-setting': {
      const key = p.key ?? '';
      const value = p.value ?? '';
      if (key === 'style') {
        if (value !== 'cross' && value !== 'rows') throw new Error('Invalid Tools style');
        core.setStyle(value);
      } else if (key === 'invert') {
        const axis = p.axis;
        if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw new Error('Invalid inverted axis');
        if (value !== 'true' && value !== 'false') throw new Error('Invalid invert value');
        core.setInvert(axis, value === 'true');
      } else if (key === 'step') {
        const index = numberParam(context, 'index', 0, core.ui.steps.length - 1);
        if (!Number.isInteger(index)) throw new Error('Invalid step index');
        const steps = [...core.ui.steps];
        steps[index] = numberParam(context, 'value', 0.001);
        core.setSteps(steps);
      } else if (key === 'feedXY' || key === 'feedZ') core.setFeed(key, numberParam(context, 'value', key === 'feedXY' ? 1 : 0.1));
      else if (key === 'directMode') {
        if (value !== 'true' && value !== 'false') throw new Error('Invalid DIRECT setting');
        core.setDirectMode(value === 'true');
      }
      else if (key === 'directAxis') core.setDirectAxis(value);
      else if (['extrudeLen', 'extrudeSpeed', 'manualRetractLen', 'manualRetractSpeed'].includes(key)) {
        api.settingsFor(context.printerId!).set(`tools.${key}`, numberParam(context, 'value', 0.1));
      } else throw new Error('Unknown Tools setting');
      return;
    }
    case 'tools-force-move': {
      if (p.value !== 'true' && p.value !== 'false') throw new Error('Invalid Force Move state');
      core.setForceMove(p.value === 'true');
      return;
    }
    case 'tools-show-spool-tip': {
      const spoolId = numberParam(context, 'spoolId', 0);
      if (!core.meta.tools.includes(p.tool ?? '') || core.spoolIdForTool(p.tool ?? '') !== spoolId) return;
      await core.refreshSpool(spoolId);
      return;
    }
  }
}

/** Invoke a validated printer command from one mounted Tools surface.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin.
 * @param id Stable printer Action ID.
 * @param params Captured command values.
 * @param enabled Optional surface availability check.
 * @returns The host Action result.
 */
export function invokeToolsPrinterAction(
  api: PluginApi, element: Element | null, id: ToolsPrinterActionId,
  params: MpuParams = {}, enabled?: (context: ActionContext) => boolean,
): Promise<ActionResult> {
  return invokeToolsAction(api, element, id, (context, signal) => executeToolsAction(api, id, context, signal), params, enabled);
}

/** Keep only the newest committed tuning value per field while a printer Action is busy.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin.
 * @param printer Current surface printer.
 * @param enabled Whether the tuning field still exists.
 * @returns Commit and cleanup methods.
 */
export function createToolsTuningCommitter(
  api: PluginApi, element: () => Element | null, printer: () => string, enabled: (key: string) => boolean,
) {
  type Pending = { id: ToolsPrinterActionId; params: MpuParams; printerId: string; resolve: (result: ActionResult) => void };
  const pending = new Map<string, Pending>();
  let running = false;
  let disposed = false;
  let retryOff: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let currentPrinter = printer();
  /** The fallback covers a reservation released before its change listener is attached. */
  function clearRetry(): void { retryOff?.(); retryOff = null; if (retryTimer) clearTimeout(retryTimer); retryTimer = null; }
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
        const [key, next] = pending.entries().next().value as [string, Pending];
        pending.delete(key);
        if (next.printerId !== printer() || !enabled(key)) { next.resolve('unavailable'); continue; }
        const result = await invokeToolsPrinterAction(api, element(), next.id, next.params,
          () => next.printerId === printer() && enabled(key));
        if (result === 'busy' && !disposed) {
          if (pending.has(key)) next.resolve('cancelled');
          else pending.set(key, next);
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
    const next = printer();
    if (next !== currentPrinter) { currentPrinter = next; drop(); }
  });
  return {
    /** Queue one committed tuning value without replaying motion commands. */
    commit(key: string, id: ToolsPrinterActionId, params: MpuParams): Promise<ActionResult> {
      if (disposed || !enabled(key)) return Promise.resolve('unavailable');
      return new Promise(resolve => {
        pending.get(key)?.resolve('cancelled');
        pending.set(key, { id, params, printerId: printer(), resolve });
        void drain();
      });
    },
    /** Drop delayed values and subscriptions on unmount. */
    dispose(): void { disposed = true; drop(); offPrinter(); },
  };
}

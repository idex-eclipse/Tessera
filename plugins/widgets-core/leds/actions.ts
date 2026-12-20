import type { ActionContext, MpuParams, PluginApi } from '../../../plugin-sdk/src/types';
import type { UiActionBridge } from '../../shared/action-controls';
import { createWidgetActionSet } from '../action-controls';
import { runLedCommand, type LedPrinterOperation } from './data/use-leds.svelte';

/** Local controls and printer commands are shared by all built-in LED surfaces. */
const commands = {
  'leds-toggle-power': { title: 'widgets.leds.title', target: 'printer' },
  'leds-toggle-selection': { title: 'widgets.leds.title', target: 'printer' },
  'leds-set-color': { title: 'cp.color', target: 'printer' },
  'leds-set-template': { title: 'widgets.leds.template', target: 'printer' },
  'leds-hide-template': { title: 'widgets.leds.hiddenTemplates', target: 'printer' },
  'leds-open-popover': { title: 'widgets.leds.chipSection', target: 'view' },
  'leds-close-popover': { title: 'common.close', target: 'view' },
  'leds-open-template-menu': { title: 'widgets.leds.hiddenTemplates', target: 'view' },
  'leds-close-template-menu': { title: 'common.close', target: 'view' },
  'leds-select-pixels': { title: 'widgets.leds.allPixels', target: 'view' },
  'leds-toggle-section': { title: 'widgets.leds.title', target: 'view' },
  'leds-toggle-picker-section': { title: 'widgets.leds.chipSection', target: 'view' },
  'leds-pick-chip': { title: 'widgets.leds.chipSection', target: 'view' },
  'leds-select-template': { title: 'widgets.leds.template', target: 'view' },
  'leds-help-open': { title: 'widgets.leds.help.title', target: 'view' },
  'leds-help-close': { title: 'widgets.leds.help.title', target: 'view' },
  'leds-color-toggle': { title: 'cp.color', target: 'view' },
  'leds-color-close': { title: 'common.close', target: 'view' },
  'leds-color-reset': { title: 'cp.colorReset', target: 'view' },
  'leds-color-preset': { title: 'cp.color', target: 'view' },
  'leds-color-hex': { title: 'cp.color', target: 'view' },
} as const;

/** Stable local command ID for a built-in LED control. */
export type LedsActionId = keyof typeof commands;
const leds = createWidgetActionSet(commands, 'LEDs');

/** Register LEDs operations before any Core Widgets surface mounts.
 * @param api The owning Core Widgets API.
 * @returns A disposer for every LED action.
 */
export const setupLedsActions = leds.setup;
/** Invoke a mounted LED control with its host-owned printer and view.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin for the control.
 * @param id Stable local LED action ID.
 * @param run Callback bound to this view.
 * @param params Captured string selection and value.
 * @param enabled Optional availability check.
 * @returns The host Action result.
 */
export const invokeLedsAction = leds.invoke;
/** Bind LED buttons and select fields to host availability.
 * @param api The owning Core Widgets API.
 * @returns Svelte actions for mounted controls.
 */
export const ledsControls = leds.controls;

/** Execute an LED operation using the Action's printer and captured string values.
 * @param api The owning Core Widgets API.
 * @param context Captured printer and control parameters.
 * @param signal Action cancellation signal.
 * @param operation The existing LED command to execute.
 * @returns When Moonraker or settings acknowledge the change.
 */
export async function executeLedsAction(
  api: PluginApi, context: ActionContext, signal: AbortSignal, operation: LedPrinterOperation,
): Promise<void> {
  if (!context.printerId || signal.aborted) return;
  await runLedCommand(api, context.printerId, operation, context.params, signal);
}

/** Route shared color picker and help chrome through the LED owner.
 * @param api The owning Core Widgets API.
 * @returns The shared component Action bridge.
 */
export function ledsActionBridge(api: PluginApi): UiActionBridge {
  const ids = {
    'help-open': 'leds-help-open',
    'help-close': 'leds-help-close',
    'editor-toggle-color-picker': 'leds-color-toggle',
    'editor-close-color-picker': 'leds-color-close',
    'editor-reset-color': 'leds-color-reset',
    'editor-pick-preset': 'leds-color-preset',
    'editor-pick-hex': 'leds-color-hex',
  } as const;
  return { invoke: (element, id, run, params) => {
    const command = ids[id as keyof typeof ids];
    if (!command) throw new Error(`Unknown LEDs shared action: ${id}`);
    return invokeLedsAction(api, element, command, (context, signal) => run(context, signal), { ...params }).then(() => {});
  } };
}

/** Preserve the last slider or dragged color while a printer-scoped action is busy.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin for the LED view.
 * @param printer Current printer of that origin; a tab switch drops stale color.
 * @returns A latest-value sender and cleanup function.
 */
export function createLedColorCommitter(api: PluginApi, element: () => Element | null, printer: () => string) {
  let latest: { params: MpuParams; printerId: string } | null = null;
  let running = false;
  let disposed = false;
  let offChange: (() => void) | null = null;

  /** Drain one captured value at a time; superseded values never reach Moonraker. */
  async function drain(): Promise<void> {
    if (running || disposed) return;
    running = true;
    try {
      while (latest && !disposed) {
        const next = latest;
        latest = null;
        if (next.printerId !== printer()) continue;
        const result = await invokeLedsAction(
          api, element(), 'leds-set-color',
          (context, signal) => executeLedsAction(api, context, signal, 'set-color'), next.params,
        );
        if (result === 'busy' && !disposed) {
          latest ??= next;
          // Another view owns this printer command; retry when its reservation ends.
          offChange = api.actions.onChange(() => {
            offChange?.();
            offChange = null;
            queueMicrotask(() => { void drain(); });
          });
          break;
        }
      }
    } finally { running = false; }
  }

  return {
    commit(params: MpuParams) {
      if (disposed) return;
      latest = { params, printerId: printer() };
      if (!offChange) void drain();
    },
    dispose() {
      disposed = true;
      latest = null;
      offChange?.();
      offChange = null;
    },
  };
}

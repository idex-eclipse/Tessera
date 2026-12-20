import type { ActionContext, ActionResult, PluginApi } from '../../../plugin-sdk/src/types';
import { createWidgetActionSet } from '../action-controls';
import { withOutputsCore } from './data/use-outputs.svelte';

/** Printer commands and local controls are owned by one Outputs registration. */
const commands = {
  'outputs-set-value': { title: 'widgets.outputs.value', target: 'printer' },
  'outputs-toggle-section': { title: 'widgets.outputs.title', target: 'view' },
  'outputs-open-chip': { title: 'widgets.outputs.chipSection', target: 'view' },
  'outputs-close-chip': { title: 'common.close', target: 'view' },
  'outputs-pick-chip': { title: 'widgets.outputs.chipSection', target: 'view' },
  'outputs-toggle-picker-section': { title: 'widgets.outputs.chipSection', target: 'view' },
} as const;

/** Stable Action ID for an Outputs control. */
export type OutputsActionId = keyof typeof commands;
const outputs = createWidgetActionSet(commands, 'Outputs');

/** Register Outputs actions before its surfaces mount.
 * @param api The owning Core Widgets API.
 * @returns A disposer for every Outputs Action.
 */
export const setupOutputsActions = outputs.setup;
/** Invoke an Outputs control from its mounted surface.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin for the host view.
 * @param id Stable Outputs Action ID.
 * @param run Callback bound to that surface.
 * @param params Captured string selection and value.
 * @param enabled Optional availability check.
 * @returns The host Action result.
 */
export const invokeOutputsAction = outputs.invoke;
/** Bind Outputs picker buttons to host availability.
 * @param api The owning Core Widgets API.
 * @returns Svelte actions for mounted controls.
 */
export const outputsControls = outputs.controls;

/** Send a validated output command to the printer captured by the host.
 * @param api The owning Core Widgets API.
 * @param context Captured printer, output ID and raw value.
 * @param signal Action cancellation signal.
 * @returns Moonraker request completion.
 */
export async function executeOutputValue(api: PluginApi, context: ActionContext, signal: AbortSignal): Promise<void> {
  if (!context.printerId || signal.aborted) return;
  const { id, value } = context.params;
  if (!id || value === undefined || value.trim() === '') throw new Error('Output selection or value is missing');
  const raw = Number(value);
  await withOutputsCore(api, context.printerId, core => core.setValue(id, raw, signal));
}

/** Keep the last committed value of each output while a printer Action is busy.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin for the command.
 * @param printer Current printer; switching tabs drops pending values.
 * @param enabled Whether this output can currently be controlled.
 * @returns A commit method and lifecycle cleanup.
 */
export function createOutputCommitter(
  api: PluginApi, element: () => Element | null, printer: () => string, enabled: (id: string) => boolean,
) {
  type Pending = { raw: number; printerId: string; resolve: (result: ActionResult) => void };
  const pending = new Map<string, Pending>();
  let running = false;
  let disposed = false;
  let retryOff: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  /** A timer covers a reservation released before its change listener is attached. */
  function clearRetry(): void {
    retryOff?.();
    retryOff = null;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function retryWhenFree(): void {
    if (retryOff || disposed) return;
    const retry = () => {
      clearRetry();
      queueMicrotask(() => { void drain(); });
    };
    retryOff = api.actions.onChange(retry);
    retryTimer = setTimeout(retry, 100);
  }

  /** One printer Action serializes writes; separate outputs keep their latest values. */
  async function drain(): Promise<void> {
    if (running || disposed || retryOff) return;
    running = true;
    try {
      while (pending.size && !disposed) {
        const [id, next] = pending.entries().next().value as [string, Pending];
        pending.delete(id);
        if (next.printerId !== printer() || !enabled(id)) {
          next.resolve('unavailable');
          continue;
        }
        const result = await invokeOutputsAction(api, element(), 'outputs-set-value',
          (context, signal) => executeOutputValue(api, context, signal),
          { id, value: String(next.raw) },
          context => context.params.id === id && next.printerId === printer() && enabled(id));
        if (result === 'busy' && !disposed) {
          if (pending.has(id)) next.resolve('cancelled');
          else pending.set(id, next);
          retryWhenFree();
          break;
        }
        next.resolve(result);
      }
    } finally { running = false; }
  }

  /** Discard values that belong to a view which changed printer or unmounted. */
  function drop(): void {
    clearRetry();
    for (const next of pending.values()) next.resolve('cancelled');
    pending.clear();
  }

  const offPrinter = api.onPrinterChange(drop);
  return {
    /** Queue a raw value and resolve when its Action finishes or is superseded. */
    commit(id: string, raw: number): Promise<ActionResult> {
      if (disposed || !enabled(id)) return Promise.resolve('unavailable');
      return new Promise(resolve => {
        pending.get(id)?.resolve('cancelled');
        pending.set(id, { raw, printerId: printer(), resolve });
        void drain();
      });
    },
    /** Release subscriptions and drop uncommitted values on unmount. */
    dispose(): void {
      disposed = true;
      drop();
      offPrinter();
    },
  };
}

import type { ActionContext, PluginApi } from '../../../plugin-sdk/src/types';
import { createWidgetActionSet } from '../action-controls';
import { runLimitCommand, type LimitsState } from './data/use-limits.svelte';

/** Limits commands use printer reservations; the accordion stays in its mounted view. */
const commands = {
  'limits-set-velocity': { title: 'widgets.limits.velocity', target: 'printer' },
  'limits-set-accel': { title: 'widgets.limits.accel', target: 'printer' },
  'limits-set-scv': { title: 'widgets.limits.scv', target: 'printer' },
  'limits-set-mcr': { title: 'widgets.limits.mcr', target: 'printer' },
  'limits-toggle-section': { title: 'widgets.limits.title', target: 'view' },
} as const;

/** Stable Action ID for a built-in Limits control. */
export type LimitsActionId = keyof typeof commands;
/** A limit field has one independent latest-value queue. */
export type LimitField = keyof LimitsState;

const limits = createWidgetActionSet(commands, 'Limits');

/** Register Limits actions before its widget mounts.
 * @param api The owning Core Widgets API.
 * @returns A disposer for every Limits action.
 */
export const setupLimitsActions = limits.setup;
/** Invoke a Limits control from its mounted widget.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin for the host view.
 * @param id Stable Limits Action ID.
 * @param run Callback bound to that view.
 * @param params Captured string values for the control.
 * @param enabled Optional availability check.
 * @returns The host Action result.
 */
export const invokeLimitsAction = limits.invoke;

const fieldActions: Record<LimitField, LimitsActionId> = {
  velocity: 'limits-set-velocity', accel: 'limits-set-accel',
  scv: 'limits-set-scv', mcr: 'limits-set-mcr',
};

/** Send the value supplied at invocation to the captured printer.
 * @param api The owning Core Widgets API.
 * @param context Host-captured printer and value.
 * @param signal Action cancellation signal.
 * @param field The requested Klipper limit.
 * @returns Moonraker's request completion.
 */
export function executeLimitAction(
  api: PluginApi, context: ActionContext, signal: AbortSignal, field: LimitField,
): Promise<void> {
  if (!context.printerId || context.params.value === undefined || context.params.value.trim() === '') {
    return Promise.resolve();
  }
  return runLimitCommand(api, context.printerId, field, Number(context.params.value), signal);
}

/** Keep only the newest commit per field while its prior Action is busy.
 * @param api The owning Core Widgets API.
 * @param element Mounted widget origin.
 * @param printer Current printer; switching tabs discards old queued commits.
 * @param enabled Whether Klippy and configuration defaults are ready.
 * @returns A commit method and lifecycle cleanup.
 */
export function createLimitCommitter(
  api: PluginApi, element: () => Element | null, printer: () => string, enabled: () => boolean,
) {
  type Pending = { value: number; printerId: string };
  const pending = new Map<LimitField, Pending>();
  const running = new Set<LimitField>();
  const retries = new Map<LimitField, () => void>();
  let disposed = false;

  /** Drain a field separately so changing acceleration does not block velocity. */
  async function drain(field: LimitField): Promise<void> {
    if (disposed || running.has(field) || retries.has(field)) return;
    running.add(field);
    try {
      while (pending.has(field) && !disposed) {
        const next = pending.get(field)!;
        pending.delete(field);
        if (next.printerId !== printer() || !enabled()) continue;
        const result = await invokeLimitsAction(
          api, element(), fieldActions[field],
          (context, signal) => executeLimitAction(api, context, signal, field),
          { value: String(next.value) },
          () => enabled() && next.printerId === printer(),
        );
        if (result === 'busy' && !disposed) {
          pending.set(field, pending.get(field) ?? next);
          // A separate view may own the reservation; retry when the host releases it.
          const off = api.actions.onChange(() => {
            off();
            retries.delete(field);
            queueMicrotask(() => { void drain(field); });
          });
          retries.set(field, off);
          break;
        }
      }
    } finally {
      running.delete(field);
    }
  }

  const offPrinter = api.onPrinterChange(() => {
    pending.clear();
    for (const off of retries.values()) off();
    retries.clear();
  });

  return {
    /** Queue a committed field value for this mounted printer. */
    commit(field: LimitField, value: number): void {
      if (disposed || !enabled()) return;
      pending.set(field, { value, printerId: printer() });
      if (!retries.has(field)) void drain(field);
    },
    /** Release subscriptions and drop uncommitted values on unmount. */
    dispose(): void {
      disposed = true;
      pending.clear();
      for (const off of retries.values()) off();
      retries.clear();
      offPrinter();
    },
  };
}

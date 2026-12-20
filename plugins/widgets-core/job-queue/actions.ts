import type { ActionContext, PluginApi } from '../../../plugin-sdk/src/types';
import type { UiActionBridge } from '../../shared/action-controls';
import { createWidgetActionSet } from '../action-controls';
import { runJobQueueCommand, type JobQueueCommand } from './data/use-job-queue.svelte';

/** Queue operations have stable IDs across the dashboard widget and Fleet dialog. */
const commands = {
  'job-queue-start': { title: 'widgets.jobQueue.start', target: 'printer' },
  'job-queue-pause': { title: 'widgets.jobQueue.pause', target: 'printer' },
  'job-queue-ask-clear': { title: 'widgets.jobQueue.clear', target: 'view' },
  'job-queue-clear': { title: 'widgets.jobQueue.clear', target: 'printer' },
  'job-queue-cancel-clear': { title: 'common.cancel', target: 'view' },
  'job-queue-jump': { title: 'widgets.jobQueue.jump', target: 'printer' },
  'job-queue-remove': { title: 'widgets.jobQueue.remove', target: 'printer' },
  'job-queue-fleet-open': { title: 'widgets.jobQueue.title', target: 'view' },
  'job-queue-fleet-close': { title: 'common.close', target: 'view' },
} as const;

/** Local Action ID for a Jobs Queue control. */
export type JobQueueActionId = keyof typeof commands;
const queue = createWidgetActionSet(commands, 'Jobs Queue');

/** Register Jobs Queue actions for the current Core Widgets generation.
 * @param api The owning Core Widgets API.
 * @returns A disposer for every queue action.
 */
export const setupJobQueueActions = queue.setup;
/** Invoke a mounted queue control through its host-owned view.
 * @returns The host Action result.
 */
export const invokeJobQueueAction = queue.invoke;
/** Bind queue buttons to their Action availability and busy state.
 * @returns Svelte actions for mounted buttons.
 */
export const jobQueueControls = queue.controls;

/** Execute one Moonraker queue command against the printer captured by the host.
 * @param api The owning Core Widgets API.
 * @param context Captured printer and optional job ID.
 * @param signal Action cancellation signal.
 * @param command Queue operation to run.
 * @returns When Moonraker acknowledges the operation.
 */
export async function executeJobQueueAction(
  api: PluginApi, context: ActionContext, signal: AbortSignal, command: JobQueueCommand,
): Promise<void> {
  if (!context.printerId || signal.aborted) return;
  await runJobQueueCommand(api, context.printerId, command, context.params.jobId, signal);
}

/** Route the shared Fleet and confirmation shells through Jobs Queue's own actions.
 * @param api The owning Core Widgets API.
 * @returns The shared component Action bridge.
 */
export function jobQueueActionBridge(api: PluginApi): UiActionBridge {
  const ids = {
    'fleet-open': 'job-queue-fleet-open',
    'fleet-close': 'job-queue-fleet-close',
    'dialog-confirm': 'job-queue-clear',
    'dialog-cancel': 'job-queue-cancel-clear',
  } as const;
  return { invoke: (element, id, run, params) => {
    const command = ids[id as keyof typeof ids];
    if (!command) throw new Error(`Unknown Jobs Queue dialog action: ${id}`);
    return invokeJobQueueAction(api, element, command, (context, signal) => run(context, signal), { ...params }).then(() => {});
  } };
}

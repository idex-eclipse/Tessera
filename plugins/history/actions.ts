import type { ActionContext, ActionDefinition, MpuParams, PluginApi } from '../../plugin-sdk/src/types';
import type { UiActionBridge } from '../shared/action-controls';
import { requestRefresh, requestSearchFocus } from '../shared/file-table/file-table-state.svelte';
import { pageHash } from '../shared/page-nav';
import { isRtl } from '../shared/popover-align';
import { historyUi, isHistoryDialogOpen, moveHistoryTab, selectHistoryTab } from './state/page-ui-state.svelte.ts';

/** The table and its page-level header share one printer-specific state scope. */
export const HISTORY_SCOPE = 'page:history';

/** A mounted callback lives only until the action which captured it settles. */
interface PendingControl {
  id: string;
  run(context: ActionContext, signal: AbortSignal): void | Promise<unknown>;
}

/** Registrations and pending UI calls belong to one loaded History generation. */
interface OwnerState {
  pending: Map<string, PendingControl>;
  registrations: Map<string, () => void>;
  nextToken: number;
}

const owners = new WeakMap<PluginApi, OwnerState>();

/**
 * Open History for the printer fixed when the shortcut was invoked.
 * @param _api Owner API supplied by the manifest action contract.
 * @param context Captured printer and page selection.
 */
export function openHistory(_api: PluginApi, context: ActionContext): void {
  if (context.printerId) globalThis.location.hash = pageHash(context.printerId, 'history');
}

/**
 * Register History shortcuts before any page or Fleet panel mounts.
 * @param api Owner-scoped API for this plugin generation.
 * @returns Cleanup for registered actions and pending callbacks.
 */
export function setupHistoryActions(api: PluginApi): () => void {
  const state: OwnerState = { pending: new Map(), registrations: new Map(), nextToken: 0 };
  owners.set(api, state);
  const add = (definition: ActionDefinition) => state.registrations.set(definition.id, api.actions.register(definition));
  const keyboard = (
    id: string, titleKey: string, target: 'printer' | 'view',
    enabled: (context: ActionContext) => boolean,
    run: (context: ActionContext, signal: AbortSignal) => void | Promise<void>,
  ) => add({ id, titleKey, target,
    isEnabled: ctx => ctx.params.token ? state.pending.get(ctx.params.token)?.id === id : enabled(ctx),
    execute: (ctx, signal) => ctx.params.token
      ? Promise.resolve(state.pending.get(ctx.params.token)?.run(ctx, signal)).then(() => {}) : run(ctx, signal),
  });

  keyboard('find-history', 'history.hotkeys.find', 'view',
    ctx => Boolean(ctx.printerId && !isHistoryDialogOpen()),
    ctx => {
      if (!ctx.printerId) return;
      historyUi.showHistoryPrinterId = ctx.printerId;
      historyUi.showHistorySeq++;
      requestSearchFocus(api, HISTORY_SCOPE, ctx.printerId);
    });
  keyboard('refresh-history', 'history.hotkeys.refresh', 'printer',
    ctx => Boolean(ctx.printerId && !isHistoryDialogOpen()),
    ctx => {
      if (!ctx.printerId) return;
      requestRefresh(api, HISTORY_SCOPE, ctx.printerId);
      historyUi.refreshPrinterId = ctx.printerId;
      historyUi.refreshSeq++;
    });
  for (const [id, tab, title] of [
    ['tab-history', 'history', 'tabHistory'], ['tab-statistics', 'stats', 'tabStatistics'],
  ] as const) {
    keyboard(id, `history.hotkeys.${title}`, 'view',
      ctx => Boolean(ctx.printerId && !isHistoryDialogOpen() && historyUi.tabOrder.includes(tab)),
      () => selectHistoryTab(tab));
  }
  for (const [id, side, title] of [
    ['tab-left', 'left', 'tabLeft'], ['tab-right', 'right', 'tabRight'],
  ] as const) {
    keyboard(id, `history.hotkeys.${title}`, 'view',
      ctx => Boolean(ctx.printerId && !isHistoryDialogOpen() && historyUi.tabOrder.length > 1),
      () => moveHistoryTab(side, isRtl()));
  }

  return () => {
    owners.delete(api);
    state.pending.clear();
    for (const off of state.registrations.values()) off();
  };
}

/**
 * Run a History control in the host registry with its originating surface.
 * @param api Owner-scoped API.
 * @param element Mounted control or containing surface.
 * @param id Stable local action ID.
 * @param run Callback accepted by the host action.
 * @param params Stable selection copied into the action context.
 * @param target Busy and cancellation scope.
 * @param titleKey Localized action title.
 * @returns Completion after the host action settles.
 */
export function invokeHistoryControl(
  api: PluginApi, element: Element, id: string,
  run: (context: ActionContext | null, signal: AbortSignal | null) => void | Promise<unknown>,
  params: Readonly<MpuParams> = {}, target: 'printer' | 'view' = 'view', titleKey = 'history.title',
): Promise<void> {
  const state = owners.get(api);
  if (!state) throw new Error('History actions were not set up');
  if (!state.registrations.has(id)) {
    // Shared controls register on first use while this History generation owns them.
    state.registrations.set(id, api.actions.register({ id, titleKey, target,
      isEnabled: ctx => Boolean(ctx.params.token && state.pending.get(ctx.params.token)?.id === id),
      execute: (ctx, signal) => Promise.resolve(state.pending.get(ctx.params.token ?? '')?.run(ctx, signal)).then(() => {}),
    }));
  }
  const token = String(++state.nextToken);
  state.pending.set(token, { id, run });
  let view;
  try { view = api.actions.view(element); }
  catch (error) { state.pending.delete(token); throw error; }
  return view.invoke(id, { ...params, token }).then(() => {}).finally(() => state.pending.delete(token));
}

/**
 * Supply History-owned action invocation to shared controls.
 * @param api API of the mounted History surface.
 * @returns A narrow adapter for shared component callbacks.
 */
export function historyActionBridge(api: PluginApi): UiActionBridge {
  return { invoke: (element, id, run, params, target, titleKey) =>
    invokeHistoryControl(api, element, id, run, params, target, titleKey) };
}

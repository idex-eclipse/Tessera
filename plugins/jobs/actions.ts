import type { ActionContext, ActionDefinition, MpuParams, PluginApi } from '../../plugin-sdk/src/types';
import type { UiActionBridge } from '../shared/action-controls';
import { hasSearchField, requestRefresh, requestSearchFocus } from '../shared/file-table/file-table-state.svelte';
import { pageHash } from '../shared/page-nav';
import { isEditorOpen } from '../shared/text-editor-dialog/editor-state.svelte';
import { jobsUi } from './state/page-ui-state.svelte';

/** The page shortcut and its mounted search field share this printer-specific scope. */
export const JOBS_PAGE_SCOPE = 'page:gcodes';

/** A UI callback exists only while the invocation that captured it is pending. */
interface PendingControl {
  id: string;
  run(context: ActionContext, signal: AbortSignal): void | Promise<unknown>;
}

/** Registrations belong to one enabled generation of Jobs. */
interface OwnerState {
  pending: Map<string, PendingControl>;
  registrations: Map<string, () => void>;
  nextToken: number;
}

const owners = new WeakMap<PluginApi, OwnerState>();

/**
 * Open Jobs for the printer captured by the host when the shortcut fires.
 * @param _api Owner API supplied by the manifest action contract.
 * @param context Captured action context.
 */
export function openJobs(_api: PluginApi, context: ActionContext): void {
  if (context.printerId) globalThis.location.hash = pageHash(context.printerId, 'jobs');
}

/**
 * Leave the global shortcut to the browser while a Jobs modal or editor owns focus.
 * @param _api Owner API supplied by the manifest action contract.
 * @param context Captured printer selection.
 * @returns Whether opening the page is currently available.
 */
export function canOpenJobs(_api: PluginApi, context: ActionContext): boolean {
  return Boolean(context.printerId && !isEditorOpen() && !jobsUi.modalOpen);
}

/**
 * Register Jobs shortcuts before any surface mounts.
 * @param api Owner API for this plugin generation.
 * @returns Cleanup for runtime actions and pending UI callbacks.
 */
export function setupJobsActions(api: PluginApi): () => void {
  const state: OwnerState = { pending: new Map(), registrations: new Map(), nextToken: 0 };
  owners.set(api, state);
  const blocked = () => isEditorOpen() || jobsUi.modalOpen;
  const keyboard = (
    id: string, titleKey: string, target: 'printer' | 'view',
    enabled: (context: ActionContext) => boolean,
    run: (context: ActionContext) => void,
  ) => {
    const definition: ActionDefinition = {
      id, titleKey, target,
      isEnabled: ctx => ctx.params.token
        ? state.pending.get(ctx.params.token)?.id === id
        : enabled(ctx),
      execute: (ctx, signal) => ctx.params.token
        ? Promise.resolve(state.pending.get(ctx.params.token)?.run(ctx, signal)).then(() => {})
        : run(ctx),
    };
    state.registrations.set(id, api.actions.register(definition));
  };
  keyboard('find-job', 'jobs.hotkeys.find', 'view',
    ctx => Boolean(ctx.printerId && !blocked() && hasSearchField(api, JOBS_PAGE_SCOPE, ctx.printerId)),
    ctx => { if (ctx.printerId) requestSearchFocus(api, JOBS_PAGE_SCOPE, ctx.printerId); });
  keyboard('refresh-jobs', 'jobs.hotkeys.refresh', 'view',
    ctx => Boolean(ctx.printerId && !blocked() && hasSearchField(api, JOBS_PAGE_SCOPE, ctx.printerId)),
    ctx => { if (ctx.printerId) requestRefresh(api, JOBS_PAGE_SCOPE, ctx.printerId); });
  return () => {
    owners.delete(api);
    state.pending.clear();
    for (const off of state.registrations.values()) off();
  };
}

/**
 * Invoke a mounted Jobs control with a stable action ID and captured parameters.
 * @param api Owner API.
 * @param element Mounted control or containing surface.
 * @param id Local action ID.
 * @param run Callback to execute under the host action.
 * @param params Selection copied into the action context.
 * @param target Cancellation and busy scope.
 * @param titleKey Localized title for a lazily registered control.
 * @returns Completion after the host action settles.
 */
export function invokeJobsControl(
  api: PluginApi, element: Element, id: string,
  run: (context: ActionContext | null, signal: AbortSignal | null) => void | Promise<unknown>,
  params: Readonly<MpuParams> = {}, target: 'printer' | 'view' = 'view', titleKey = 'jobs.title',
): Promise<void> {
  const state = owners.get(api);
  if (!state) throw new Error('Jobs actions were not set up');
  if (!state.registrations.has(id)) {
    // Shared controls register when this Jobs generation first invokes them.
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
 * Connect shared Jobs controls to their owning action registry.
 * @param api API of the mounted Jobs surface.
 * @returns Adapter for shared component callbacks.
 */
export function jobsActionBridge(api: PluginApi): UiActionBridge {
  return { invoke: (element, id, run, params, target, titleKey) =>
    invokeJobsControl(api, element, id, run, params, target, titleKey) };
}

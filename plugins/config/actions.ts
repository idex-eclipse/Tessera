import type { ActionContext, ActionDefinition, MpuParams, PluginApi } from '../../plugin-sdk/src/types';
import type { UiActionBridge } from '../shared/action-controls';
import { pageHash } from '../shared/page-nav';
import { hasSearchField, requestSearchFocus } from '../shared/file-table/file-table-state.svelte';
import { canRunEditorHotkey, isEditorOpen, runEditorHotkey, type EditorHotkeyAction } from '../shared/text-editor-dialog/editor-state.svelte';
import { editorSession } from './state/editor-session.svelte';
import { activeSearchScope, setTab } from './state/page-ui-state.svelte.ts';

/** A mounted UI callback is held only until its originating action finishes. */
interface PendingControl {
  id: string;
  run(context: ActionContext, signal: AbortSignal): void | Promise<unknown>;
}

interface OwnerState {
  pending: Map<string, PendingControl>;
  registrations: Map<string, () => void>;
  nextToken: number;
}

const owners = new WeakMap<PluginApi, OwnerState>();
const EDITOR_COMMANDS: Readonly<Record<string, EditorHotkeyAction>> = {
  'editor-replace': 'replace', 'editor-save': 'save', 'editor-help': 'help',
  'editor-close': 'close', 'editor-peek': 'peek', 'editor-open-macro': 'open',
};

/**
 * Open Config for the printer fixed when the shortcut was invoked.
 * @param _api Owner API supplied by the manifest action contract.
 * @param context Captured printer and surface selection.
 */
export function openConfig(_api: PluginApi, context: ActionContext): void {
  if (context.printerId) globalThis.location.hash = pageHash(context.printerId, 'config');
}

/**
 * Register keyboard operations before any Config surface mounts.
 * @param api Owner-scoped API for this plugin generation.
 * @returns Cleanup that revokes all registrations and pending UI callbacks.
 */
export function setupConfigActions(api: PluginApi): () => void {
  const state: OwnerState = { pending: new Map(), registrations: new Map(), nextToken: 0 };
  owners.set(api, state);
  const add = (definition: ActionDefinition) => state.registrations.set(definition.id, api.actions.register(definition));
  const keyboard = (
    id: string, titleKey: string,
    enabled: (context: ActionContext) => boolean,
    run: (context: ActionContext, signal: AbortSignal) => void | Promise<void>,
  ) => add({ id, titleKey, target: 'printer',
    isEnabled: ctx => ctx.params.token ? state.pending.get(ctx.params.token)?.id === id : enabled(ctx),
    execute: (ctx, signal) => ctx.params.token
      ? Promise.resolve(state.pending.get(ctx.params.token)?.run(ctx, signal)).then(() => {}) : run(ctx, signal),
  });

  keyboard('find-file', 'config.hotkeys.find',
    ctx => Boolean(ctx.printerId && (isEditorOpen()
      ? canRunEditorHotkey('@core/config', 'find')
      : hasSearchField(api, activeSearchScope(), ctx.printerId))),
    (ctx, signal) => {
      if (!ctx.printerId) return;
      if (isEditorOpen()) return runEditorHotkey('@core/config', 'find', undefined, signal);
      else requestSearchFocus(api, activeSearchScope(), ctx.printerId);
    });
  for (const [id, command] of Object.entries(EDITOR_COMMANDS)) {
    keyboard(id, `config.hotkeys.${({
      'editor-replace': 'editorReplace', 'editor-save': 'editorSave', 'editor-help': 'editorHelp',
      'editor-close': 'editorClose', 'editor-peek': 'editorPeek', 'editor-open-macro': 'editorOpenMacro',
    } as Record<string, string>)[id]}`,
    ctx => {
      const owner = ctx.printerId;
      return Boolean(owner && canRunEditorHotkey('@core/config', command) &&
        editorSession(owner).expanded && editorSession(owner).tabs.some(tab =>
          tab.id === editorSession(owner).activeId && tab.kind === 'text'));
    },
    (_ctx, signal) => runEditorHotkey('@core/config', command, undefined, signal));
  }
  for (const [id, tab, title] of [
    ['tab-logs', 'logs', 'tabLogs'], ['tab-docs', 'docs', 'tabDocs'],
    ['tab-examples', 'config_examples', 'tabExamples'],
  ] as const) {
    keyboard(id, `config.hotkeys.${title}`,
      ctx => Boolean(ctx.printerId && !isEditorOpen()), () => setTab(tab));
  }

  return () => {
    owners.delete(api);
    state.pending.clear();
    for (const off of state.registrations.values()) off();
  };
}

/**
 * Route a mounted Config control through its named action with a captured selection.
 * @param api Owner-scoped API for this plugin generation.
 * @param element Control within a mounted Config surface.
 * @param id Stable local action ID.
 * @param run Callback to execute after the host accepts the action.
 * @param params Stable string selection copied into the action context.
 * @param target Busy and cancellation scope for a new UI action.
 * @param titleKey Localized title for a new UI action.
 * @returns Completion after the host action settles.
 */
export function invokeConfigControl(
  api: PluginApi, element: Element, id: string,
  run: (context: ActionContext | null, signal: AbortSignal | null) => void | Promise<unknown>, params: Readonly<MpuParams> = {},
  target: 'printer' | 'view' = 'view', titleKey = 'config.title',
): Promise<void> {
  const state = owners.get(api);
  if (!state) throw new Error('Config actions were not set up');
  if (!state.registrations.has(id)) {
    // Shared controls register on first mount or use; their owner remains this Config generation.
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
 * Supply owner-scoped invocation to shared controls mounted by Config.
 * @param api Owner API passed through a Config surface.
 * @returns A narrow adapter for shared component callbacks.
 */
export function configActionBridge(api: PluginApi): UiActionBridge {
  return { invoke: (element, id, run, params, target, titleKey) =>
    invokeConfigControl(api, element, id, run, params, target, titleKey) };
}

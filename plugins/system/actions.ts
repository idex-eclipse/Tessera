import type { ActionContext, ActionDefinition, MpuParams, PluginApi } from '../../plugin-sdk/src/types';
import type { UiActionBridge } from '../shared/action-controls';
import { pageHash } from '../shared/page-nav';
import { isRtl } from '../shared/popover-align';
import { moveSystemTab } from './state/system-ui-state.svelte';

/** A mounted Machine page owns the data and tabs used by its page shortcuts. */
interface PageController {
  element: Element;
  printerId(): string;
  refresh(): Promise<void>;
  select(id: string): void;
  hasTab(id: string): boolean;
}

/** The global upload shortcuts operate the currently mounted right panel. */
interface PanelController {
  element: Element;
  pick(): void;
  togglePrintAfter(): void;
  canPick(): boolean;
  canTogglePrintAfter(): boolean;
}

/** A short-lived callback retains the UI selection until its owner action completes. */
interface PendingControl {
  id: string;
  run(context: ActionContext, signal: AbortSignal): void | Promise<unknown>;
}

interface OwnerState {
  page: PageController | null;
  panel: PanelController | null;
  pending: Map<string, PendingControl>;
  registered: Map<string, { off: () => void; target: 'printer' | 'view' }>;
  nextToken: number;
}

const owners = new WeakMap<PluginApi, OwnerState>();

/** Open Machine for the printer selected when M was pressed. */
export function openMachine(_api: PluginApi, context: ActionContext): void {
  if (context.printerId) globalThis.location.hash = pageHash(context.printerId, 'machine');
}

/** Open the monitoring tab for the printer attached to a System notification. */
export function openSystemMonitoring(_api: PluginApi, context: ActionContext): void {
  if (context.printerId) globalThis.location.hash = `${pageHash(context.printerId, 'machine')}?section=monitoring`;
}

/** Register shortcuts before System surfaces mount, and revoke them with the plugin generation. */
export function setupSystemActions(api: PluginApi): () => void {
  const state: OwnerState = { page: null, panel: null, pending: new Map(), registered: new Map(), nextToken: 0 };
  owners.set(api, state);
  const fixed: Array<() => void> = [];
  const register = (definition: ActionDefinition) => fixed.push(api.actions.register(definition));
  const page = (context: ActionContext) => {
    const mounted = state.page;
    return context.pageId === 'machine' && mounted?.element.isConnected &&
      mounted.printerId() === context.printerId ? mounted : null;
  };
  const panel = () => state.panel?.element.isConnected ? state.panel : null;

  register({ id: 'upload-file', titleKey: 'system.hotkeys.uploadFile', target: 'app',
    isEnabled: () => Boolean(panel()?.canPick()), execute: () => panel()?.pick() });
  register({ id: 'toggle-print-after', titleKey: 'system.hotkeys.togglePrintAfter', target: 'app',
    isEnabled: () => Boolean(panel()?.canTogglePrintAfter()), execute: () => panel()?.togglePrintAfter() });
  register({ id: 'refresh-machine', titleKey: 'system.hotkeys.refresh', target: 'printer',
    isEnabled: context => Boolean(page(context)), execute: context => page(context)?.refresh() });
  for (const [id, tab, title] of [
    ['tab-overview', 'overview', 'tabOverview'],
    ['tab-monitoring', 'monitoring', 'tabMonitoring'],
    ['tab-maintenance', 'maintenance', 'tabMaintenance'],
  ] as const) {
    register({ id, titleKey: `system.hotkeys.${title}`, target: 'printer',
      isEnabled: context => Boolean(page(context)?.hasTab(tab)),
      execute: context => page(context)?.select(tab) });
  }
  for (const side of ['left', 'right'] as const) {
    register({ id: `tab-${side}`, titleKey: `system.hotkeys.tab${side === 'left' ? 'Left' : 'Right'}`,
      target: 'printer', isEnabled: context => Boolean(page(context)),
      execute: () => moveSystemTab(side, isRtl()) });
  }
  return () => {
    owners.delete(api);
    state.pending.clear();
    for (const off of fixed) off();
    for (const item of state.registered.values()) item.off();
  };
}

/** Attach the current page so page shortcuts cannot act on a hidden or replaced page. */
export function bindSystemPage(api: PluginApi, controller: PageController): () => void {
  const state = owners.get(api);
  if (!state) throw new Error('System actions were not set up');
  state.page = controller;
  api.actions.invalidate();
  return () => { if (state.page === controller) state.page = null; api.actions.invalidate(); };
}

/** Attach the right-panel controls used by the global U and P shortcuts. */
export function bindSystemPanel(api: PluginApi, controller: PanelController): () => void {
  const state = owners.get(api);
  if (!state) throw new Error('System actions were not set up');
  state.panel = controller;
  api.actions.invalidate();
  return () => { if (state.panel === controller) state.panel = null; api.actions.invalidate(); };
}

/**
 * Run a mounted control under one stable System action ID.
 * The token keeps a selected file or dialog callback out of the string-only action context.
 */
export function invokeSystemControl(
  api: PluginApi, element: Element, id: string,
  run: (context: ActionContext | null, signal: AbortSignal | null) => void | Promise<unknown>,
  params: Readonly<MpuParams> = {}, target: 'printer' | 'view' = 'view', titleKey = 'system.pageTitle',
): Promise<void> {
  const state = owners.get(api);
  if (!state) throw new Error('System actions were not set up');
  const previous = state.registered.get(id);
  if (previous && previous.target !== target) throw new Error(`System action target changed: ${id}`);
  if (!previous) {
    const off = api.actions.register({ id, titleKey, target,
      isEnabled: context => Boolean(context.params.token && state.pending.get(context.params.token)?.id === id),
      execute: (context, signal) => Promise.resolve(state.pending.get(context.params.token ?? '')?.run(context, signal)).then(() => {}),
    });
    state.registered.set(id, { off, target });
  }
  const token = String(++state.nextToken);
  state.pending.set(token, { id, run });
  let view;
  try { view = api.actions.view(element); }
  catch (error) { state.pending.delete(token); throw error; }
  return view.invoke(id, { ...params, token }).then(() => {}).finally(() => state.pending.delete(token));
}

/** Adapt shared dialogs, tabs and popovers to System's owner-scoped action registry. */
export function systemActionBridge(api: PluginApi): UiActionBridge {
  return { invoke: (element, id, run, params, target, titleKey) =>
    invokeSystemControl(api, element, id, run, params, target, titleKey) };
}

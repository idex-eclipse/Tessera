import type { ActionContext, ActionResult, MpuParams, PluginApi } from '../../../plugin-sdk/src/types';
import { createWidgetActionSet } from '../action-controls';
import type { UiActionBridge } from '../../shared/action-controls';
import { buildMacroScript, macroParamIssue } from '../../shared/macro-params';
import { withMacrosCore } from './data/use-macros.svelte';

/** Printer changes and mounted view controls share one owner registration. */
const commands = {
  'macros-run': { title: 'widgets.macros.run', target: 'printer' },
  'macros-add-group': { title: 'widgets.macros.addGroup', target: 'printer' },
  'macros-rename-group': { title: 'widgets.macros.group', target: 'printer' },
  'macros-delete-group': { title: 'widgets.macros.deleteGroup', target: 'printer' },
  'macros-toggle-group': { title: 'widgets.macros.group', target: 'printer' },
  'macros-toggle-ungrouped': { title: 'widgets.macros.ungrouped', target: 'printer' },
  'macros-commit-order': { title: 'widgets.macros.dragGroup', target: 'printer' },
  'macros-hide-drop': { title: 'widgets.macros.hide', target: 'printer' },
  'macros-move': { title: 'widgets.macros.group', target: 'printer' },
  'macros-set-alias': { title: 'widgets.macros.alias', target: 'printer' },
  'macros-set-color': { title: 'widgets.macros.color', target: 'printer' },
  'macros-set-hidden': { title: 'widgets.macros.hide', target: 'printer' },
  'macros-set-confirm': { title: 'widgets.macros.confirm', target: 'printer' },
  'macros-set-tooltips': { title: 'widgets.macros.tooltips', target: 'printer' },
  'macros-toggle-edit': { title: 'widgets.macros.edit', target: 'view' },
  'macros-toggle-settings': { title: 'widgets.macros.settings', target: 'view' },
  'macros-close-settings': { title: 'common.close', target: 'view' },
  'macros-escape-header': { title: 'common.close', target: 'view' },
  'macros-help-open': { title: 'widgets.macros.help.Title', target: 'view' },
  'macros-help-close': { title: 'widgets.macros.help.Title', target: 'view' },
  'macros-open-editor': { title: 'widgets.macros.edit', target: 'view' },
  'macros-close-editor': { title: 'common.close', target: 'view' },
  'macros-open-params': { title: 'widgets.macros.paramsOpen', target: 'view' },
  'macros-close-params': { title: 'common.close', target: 'view' },
  'macros-submit-params': { title: 'widgets.macros.paramsRun', target: 'view' },
  'macros-open-run-confirm': { title: 'widgets.macros.confirmTitle', target: 'view' },
  'macros-cancel-run-confirm': { title: 'common.cancel', target: 'view' },
  'macros-open-delete-confirm': { title: 'widgets.macros.deleteGroup', target: 'view' },
  'macros-cancel-delete-confirm': { title: 'common.cancel', target: 'view' },
  'macros-open-chip': { title: 'widgets.macros.chipSection', target: 'view' },
  'macros-close-chip': { title: 'common.close', target: 'view' },
  'macros-pick-chip': { title: 'widgets.macros.chipSection', target: 'view' },
  'macros-toggle-picker-section': { title: 'widgets.macros.chipSection', target: 'view' },
  'macros-color-toggle': { title: 'widgets.macros.color', target: 'view' },
  'macros-color-close': { title: 'common.close', target: 'view' },
  'macros-color-reset': { title: 'widgets.macros.color', target: 'view' },
  'macros-color-preset': { title: 'widgets.macros.color', target: 'view' },
  'macros-color-hex': { title: 'widgets.macros.color', target: 'view' },
} as const;

/** Stable Action ID for Macros surfaces. */
export type MacrosActionId = keyof typeof commands;
/** Settings operations must use the printer captured by the host. */
export type MacroSettingActionId = Extract<MacrosActionId,
  'macros-add-group' | 'macros-rename-group' | 'macros-delete-group' |
  'macros-toggle-group' | 'macros-toggle-ungrouped' | 'macros-commit-order' |
  'macros-hide-drop' | 'macros-move' | 'macros-set-alias' | 'macros-set-color' |
  'macros-set-hidden' | 'macros-set-confirm' | 'macros-set-tooltips'>;

const macros = createWidgetActionSet(commands, 'Macros');

/** Register Macros operations before its surfaces mount.
 * @param api The owning Core Widgets API.
 * @returns A disposer for every Macros Action.
 */
export const setupMacrosActions = macros.setup;
/** Invoke a Macros control from its mounted surface.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin for the host view.
 * @param id Stable Macros Action ID.
 * @param run Callback bound to that surface.
 * @param params Captured string selection and values.
 * @param enabled Optional availability check.
 * @returns The host Action result.
 */
export const invokeMacrosAction = macros.invoke;
/** Bind Macros buttons and changed fields to host availability.
 * @param api The owning Core Widgets API.
 * @returns Svelte actions for mounted controls.
 */
export const macrosControls = macros.controls;

/** Run a known macro with validated values on the Action's printer.
 * @param api The owning Core Widgets API.
 * @param context Captured macro name, values and printer.
 * @param signal Action cancellation signal.
 * @returns Moonraker's request completion.
 */
export async function executeMacroRun(api: PluginApi, context: ActionContext, signal: AbortSignal): Promise<void> {
  if (!context.printerId || signal.aborted) return;
  const name = context.params.name ?? '';
  let values: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(context.params.values ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid macro values');
    if (Object.values(parsed).some(value => typeof value !== 'string')) throw new Error('Invalid macro values');
    values = parsed as Record<string, string>;
  } catch { throw new Error('Invalid macro values'); }
  await withMacrosCore(api, context.printerId, async core => {
    if (signal.aborted) return;
    if (!core.liveNames.includes(name)) throw new Error('Macro is no longer available');
    const params = core.paramsByMacro[name] ?? [];
    // The widget's main button still sends a bare macro; typed menu submissions are validated.
    if (context.params.validate === 'true' &&
      params.some(param => macroParamIssue(param, values[param.name] ?? '') !== null)) {
      throw new Error('Macro parameters are invalid');
    }
    await core.run(buildMacroScript(name, params, values));
  });
}

/** Apply one validated settings change to the Action's printer.
 * @param api The owning Core Widgets API.
 * @param context Captured printer and settings values.
 * @param signal Action cancellation signal.
 * @param id Stable settings operation ID.
 * @returns When the per-printer settings write finishes.
 */
export async function executeMacroSetting(
  api: PluginApi, context: ActionContext, signal: AbortSignal, id: MacroSettingActionId,
): Promise<void> {
  if (!context.printerId || signal.aborted) return;
  await withMacrosCore(api, context.printerId, core => {
    if (signal.aborted) return;
    const { name = '', groupId = '', value = '' } = context.params;
    const known = core.liveNames.includes(name);
    const group = core.cfg.groups.some(item => item.id === groupId);
    const bool = value === 'true' ? true : value === 'false' ? false : null;
    // Missing selections must fail instead of reporting a successful no-op to a dialog.
    const requireName = () => { if (!known) throw new Error('Macro is no longer available'); };
    const requireGroup = () => { if (!group) throw new Error('Macro group is no longer available'); };
    const requireBool = () => { if (bool === null) throw new Error('Invalid macro setting'); return bool; };
    switch (id) {
      case 'macros-add-group': core.addGroup(value); break;
      case 'macros-toggle-ungrouped': core.toggleUngrouped(); break;
      case 'macros-commit-order': core.commit(); break;
      case 'macros-toggle-group': requireGroup(); core.toggleCollapsed(groupId); break;
      case 'macros-rename-group': requireGroup(); core.renameGroup(groupId, value); break;
      case 'macros-delete-group': requireGroup(); core.deleteGroup(groupId); break;
      case 'macros-hide-drop': requireName(); core.setHidden(name, true); break;
      case 'macros-move':
        requireName();
        if (groupId) requireGroup();
        core.moveMacro(name, groupId);
        break;
      case 'macros-set-alias': requireName(); core.setAlias(name, value); break;
      case 'macros-set-color':
        requireName();
        if (value !== '' && !/^#[0-9a-f]{6}$/i.test(value)) throw new Error('Invalid macro color');
        core.setColor(name, value || null);
        break;
      case 'macros-set-hidden': requireName(); core.setHidden(name, requireBool()); break;
      case 'macros-set-confirm': requireName(); core.setConfirm(name, requireBool()); break;
      case 'macros-set-tooltips': core.setTooltips(requireBool()); break;
    }
  });
}

/** Invoke a settings operation with its captured printer and mounted view.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin for the control.
 * @param id Stable Macros settings Action ID.
 * @param params Captured string settings values.
 * @returns The host Action result.
 */
export function invokeMacroSetting(
  api: PluginApi, element: Element | null, id: MacroSettingActionId, params: MpuParams = {},
): Promise<ActionResult> {
  return invokeMacrosAction(api, element, id,
    (context, signal) => executeMacroSetting(api, context, signal, id), params);
}

/** Route controls inside shared menus and dialogs through Macros-owned Actions.
 * @param api The owning Core Widgets API.
 * @param ids Shared control names mapped to Macros Action IDs.
 * @returns The shared component Action bridge.
 */
export function macrosActionBridge(api: PluginApi, ids: Readonly<Record<string, MacrosActionId>>): UiActionBridge {
  return { invoke: (element, id, run, params) => {
    const action = ids[id];
    if (!action) throw new Error(`Unknown Macros shared action: ${id}`);
    return invokeMacrosAction(api, element, action,
      (context, signal) => run(context, signal), { ...params }).then(() => {});
  } };
}

/** Preserve the last picked color while an earlier per-printer settings Action is busy.
 * @param api The owning Core Widgets API.
 * @param element Mounted origin for the editor.
 * @param printer Current printer; a tab switch drops stale color.
 * @returns A latest-value sender and cleanup function.
 */
export function createMacroColorCommitter(api: PluginApi, element: () => Element | null, printer: () => string) {
  let latest: { name: string; value: string; printerId: string } | null = null;
  let running = false;
  let disposed = false;
  let offChange: (() => void) | null = null;

  /** Drain one color at a time; superseded drag values never reach settings. */
  async function drain(): Promise<void> {
    if (running || disposed || offChange) return;
    running = true;
    try {
      while (latest && !disposed) {
        const next = latest;
        latest = null;
        if (next.printerId !== printer()) continue;
        const result = await invokeMacroSetting(api, element(), 'macros-set-color',
          { name: next.name, value: next.value });
        if (result === 'busy' && !disposed) {
          latest ??= next;
          // A separate view may own this setting; retry when its reservation ends.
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

  const offPrinter = api.onPrinterChange(() => {
    latest = null;
    offChange?.();
    offChange = null;
  });

  return {
    /** Queue the most recent picked color for this mounted printer. */
    commit(name: string, value: string): void {
      if (disposed) return;
      latest = { name, value, printerId: printer() };
      if (!offChange) void drain();
    },
    /** Drop delayed values and subscriptions on unmount. */
    dispose(): void {
      disposed = true;
      latest = null;
      offChange?.();
      offChange = null;
      offPrinter();
    },
  };
}

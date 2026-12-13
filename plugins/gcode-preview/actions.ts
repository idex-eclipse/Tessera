import type { ActionContext, ActionView, MpuParams, PluginApi } from '../../plugin-sdk/src/types';
import { pageHash } from '../shared/page-nav';

/** A mounted control keeps view-local state out of the plugin's action registry. */
interface Control {
  /** Executes a command using the immutable host selection. */
  run(context: ActionContext, signal: AbortSignal): void | Promise<void>;
  /** Rejects impossible or stale selections before keyboard input is consumed. */
  enabled?(context: ActionContext): boolean;
}
/** A surface can host several controllers, such as a viewer and its exclusion dialog. */
interface Panel {
  controls: Record<string, Control>;
  dialogOpen?: () => boolean;
}
const panels = new WeakMap<PluginApi, Map<string, Set<Panel>>>();

// Reuse existing localized labels so Settings keeps the same shortcut titles.
const titles: Record<string, string> = {
  'layer-up': 'hotkeys.layerUp', 'layer-down': 'hotkeys.layerDown',
  'layer-up-10': 'hotkeys.layerUp10', 'layer-down-10': 'hotkeys.layerDown10',
  'layer-first': 'hotkeys.layerFirst', 'layer-last': 'hotkeys.layerLast',
  'toggle-travel': 'hotkeys.travel', 'toggle-bounds': 'hotkeys.bounds',
  'toggle-mode': 'hotkeys.mode', 'toggle-follow': 'hotkeys.follow',
  'toggle-color': 'hotkeys.color', 'clear-preview': 'hotkeys.clear',
  'reload-preview': 'hotkeys.reload', 'set-mode': 'hotkeys.mode',
  'set-follow': 'follow', 'set-prev': 'prevLayer', 'set-next': 'nextLayer',
  'set-travel': 'showTravel', 'set-bounds': 'bounds', 'set-color': 'hotkeys.color',
  'request-exclude': 'excludeConfirmTitle', 'exclude-object': 'excludeConfirmTitle',
  'toggle-objects': 'objects', 'toggle-help': 'help.Title',
};

/** Finds one live owner in the originating view and suppresses background commands behind a dialog. */
function controlFor(api: PluginApi, ctx: ActionContext, id: string): Control | undefined {
  const mounted = panels.get(api)?.get(ctx.viewId ?? '');
  if (!mounted || id !== 'exclude-object' && [...mounted].some(panel => panel.dialogOpen?.())) return;
  let selected: Control | undefined;
  for (const panel of mounted) {
    const control = panel.controls[id];
    if (!control || control.enabled && !control.enabled(ctx)) continue;
    if (selected) return;
    selected = control;
  }
  return selected;
}

/** Registers preview operations before any page or widget mounts.
 * @param api Owner-scoped plugin API.
 * @returns Cleanup for this plugin generation.
 */
export function setupPreviewActions(api: PluginApi): () => void {
  const views = new Map<string, Set<Panel>>();
  panels.set(api, views);
  const disposers = Object.entries(titles).map(([id, title]) => api.actions.register({
    id, titleKey: `gcodePreview.${title}`,
    target: id === 'exclude-object' ? 'printer' : 'view',
    isEnabled: ctx => Boolean(controlFor(api, ctx, id)),
    execute: (ctx, signal) => controlFor(api, ctx, id)?.run(ctx, signal),
  }));
  return () => { panels.delete(api); for (const off of disposers) off(); };
}

/** Opens the preview page for the printer captured by the host, including in Fleet.
 * @param _api Owner-scoped plugin API; the handler needs only the captured context.
 * @param ctx Immutable invocation selection.
 */
export function openPreview(_api: PluginApi, ctx: ActionContext): void {
  if (ctx.printerId) globalThis.location.hash = pageHash(ctx.printerId, 'gcode-preview') +
    (ctx.params.file ? `?file=${encodeURIComponent(ctx.params.file)}` : '');
}

/** Sends a confirmed exclusion through the guarded Moonraker proxy for the captured printer.
 * @param api Owner-scoped plugin API.
 * @param ctx Selection containing the printer and verified object name.
 * @returns The Moonraker request, including any rejection for Action API reporting.
 */
export async function excludePreviewObject(api: PluginApi, ctx: ActionContext): Promise<void> {
  if (!ctx.printerId || !ctx.params.name) throw new Error('Missing exclusion target');
  await api.moonrakerFor(ctx.printerId).request('printer.gcode.script', {
    script: `EXCLUDE_OBJECT NAME=${ctx.params.name}`,
  });
}

/** Supplies lifecycle-safe bindings for preview controls and their availability.
 * @param api Owner-scoped plugin API.
 * @returns DOM actions for panel registration and button or input activation.
 */
export function previewControls(api: PluginApi) {
  /** Registers a mounted controller under its host-assigned view ID. */
  function bind(element: HTMLElement, panel: Panel) {
    const view = api.actions.view(element);
    const views = panels.get(api)!;
    const mounted = views.get(view.id) ?? new Set<Panel>();
    views.set(view.id, mounted);
    mounted.add(panel);
    api.actions.invalidate();
    return { destroy() {
      mounted.delete(panel);
      if (!mounted.size) views.delete(view.id);
      api.actions.invalidate();
    } };
  }

  /** Stable button action and optional row selection. */
  type Binding = { id: string; params?: MpuParams; stop?: boolean };
  /** Uses one host operation for clicks and availability, including pending state. */
  function button(element: HTMLButtonElement, binding: Binding) {
    const view: ActionView = api.actions.view(element);
    const render = () => { element.disabled = !view.state(binding.id, binding.params).enabled; };
    const click = (event: MouseEvent) => {
      if (binding.stop) event.stopPropagation();
      void view.invoke(binding.id, binding.params);
    };
    element.addEventListener('click', click);
    const off = api.actions.onChange(render);
    render();
    return { update(next: Binding) { binding = next; render(); }, destroy() {
      off(); element.removeEventListener('click', click);
    } };
  }

  /** Reads the new value after the browser updates an input or select. */
  type ChangeBinding = { id: string; params: (element: HTMLInputElement | HTMLSelectElement) => MpuParams };
  /** Runs discrete form changes through actions while keeping native focus behavior. */
  function change(element: HTMLInputElement | HTMLSelectElement, binding: ChangeBinding) {
    const view = api.actions.view(element);
    const render = () => { element.disabled = !view.state(binding.id, binding.params(element)).enabled; };
    const changed = () => { void view.invoke(binding.id, binding.params(element)); };
    element.addEventListener('change', changed);
    const off = api.actions.onChange(render);
    render();
    return { update(next: ChangeBinding) { binding = next; render(); }, destroy() {
      off(); element.removeEventListener('change', changed);
    } };
  }

  return { bind, button, change };
}

/** Routes the shared help trigger through the same view as its owner.
 * @param api Owner-scoped plugin API.
 * @returns Trigger binding accepted by HeaderHelp.
 */
export function previewHelpButton(api: PluginApi) {
  return (node: HTMLButtonElement, toggle: () => void) => {
    const controls = previewControls(api);
    const panel = controls.bind(node, { controls: { 'toggle-help': { run: toggle } } });
    const button = controls.button(node, { id: 'toggle-help' });
    return () => { button.destroy(); panel.destroy(); };
  };
}

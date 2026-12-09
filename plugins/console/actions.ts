import type { ActionContext, ActionView, MpuParams, PluginApi } from '../../plugin-sdk/src/types';
import { pageHash } from '../shared/page-nav';
import { clearLines, getPrefs, isConnected, refreshNow, setPrefs } from './data/console-session.svelte';

/** Local UI callbacks capture only the component that owns the selected input or menu. */
interface Control {
  run(context: ActionContext): void;
  enabled?(context: ActionContext): boolean;
}
type Controls = Record<string, Control>;
interface Panel {
  controls: Controls;
  filtersOpen?: () => boolean;
}
const panels = new WeakMap<PluginApi, Map<string, Set<Panel>>>();

const titles = {
  'focus-input': 'hotkeys.focusInput', 'toggle-filters': 'hotkeys.filters',
  'toggle-filtering': 'filters.enable', 'add-filter': 'filters.add', 'remove-filter': 'filters.remove',
  'preset-temperature': 'filters.presetTemp', 'pick-command': 'commandList', 'pick-line': 'commandList',
  'accept-hint': 'help.AutocompleteTitle', 'toggle-help': 'help.Title', 'error-help': 'help.Title',
} as const;

/** Resolves exactly one live controller for the selected item in this surface. */
function controlFor(api: PluginApi, ctx: ActionContext, id: string): Control | undefined {
  const mounted = panels.get(api)?.get(ctx.viewId ?? '');
  if (!mounted) return;
  let selected: Control | undefined;
  for (const panel of mounted) {
    const control = panel.controls[id];
    if (!control || (control.enabled && !control.enabled(ctx))) continue;
    if (selected) return;
    selected = control;
  }
  return selected;
}

/** Registers the Console operations once, including commands available before page mount. */
export function setupConsoleActions(api: PluginApi): () => void {
  const views = new Map<string, Set<Panel>>();
  panels.set(api, views);
  const disposers: Array<() => void> = [];
  // A replacement can remove the console panel while its sibling command catalog stays mounted.
  const available = (ctx: ActionContext) => {
    const panel = [...(views.get(ctx.viewId ?? '') ?? [])].find(item => item.filtersOpen);
    return panel?.filtersOpen?.() === false;
  };
  for (const [id, title] of Object.entries(titles)) {
    disposers.push(api.actions.register({
      id, titleKey: 'console.' + title, target: 'view',
      isEnabled: ctx => (id !== 'focus-input' || available(ctx)) && Boolean(controlFor(api, ctx, id)),
      execute: ctx => controlFor(api, ctx, id)?.run(ctx),
    }));
  }

  // Settings and log state are shared per printer. The originating view still gates shortcuts.
  const operations = {
    'clear-log': { title: 'clear', run: (id: string) => clearLines(api, id) },
    'refresh-log': { title: 'refresh', run: (id: string) => refreshNow(api, id) },
    'toggle-autoscroll': { title: 'autoscroll', run: (id: string) => setPrefs(api, id, { autoscroll: !getPrefs(id).autoscroll }) },
    'toggle-reverse': { title: 'reverse', run: (id: string) => setPrefs(api, id, { reverse: !getPrefs(id).reverse }) },
  };
  for (const [id, op] of Object.entries(operations)) {
    disposers.push(api.actions.register({
      id, titleKey: 'console.hotkeys.' + op.title, target: 'printer',
      isEnabled: ctx => available(ctx) && Boolean(ctx.printerId) && (id !== 'refresh-log' || isConnected(ctx.printerId!)),
      execute: ctx => op.run(ctx.printerId!),
    }));
  }
  return () => { panels.delete(api); for (const off of disposers) off(); };
}

/** Manifest handler for navigation uses the same captured printer for click and keyboard. */
export function openConsole(_api: PluginApi, ctx: ActionContext): void {
  if (ctx.printerId) globalThis.location.hash = pageHash(ctx.printerId, 'console');
}

/** Supplies Svelte DOM bindings without registering an Action for every row in a list. */
export function consoleControls(api: PluginApi) {
  function bind(element: HTMLElement, panel: Panel) {
    const view = api.actions.view(element);
    const views = panels.get(api)!;
    const items = views.get(view.id) ?? new Set<Panel>();
    views.set(view.id, items);
    items.add(panel);
    api.actions.invalidate();
    return { destroy() {
      items.delete(panel);
      if (!items.size) views.delete(view.id);
      api.actions.invalidate();
    } };
  }
  type Binding = { id: string; params?: MpuParams; stop?: boolean };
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
    return {
      update(next: Binding) { binding = next; render(); },
      destroy() { off(); element.removeEventListener('click', click); },
    };
  }
  return { bind, button };
}

/** Connects shared help UI to the Console action without changing its other consumers. */
export function consoleHelpButton(api: PluginApi, id: string, item = '') {
  return (node: HTMLButtonElement, toggle: () => void) => {
    const controls = consoleControls(api);
    const panel = controls.bind(node, { controls: {
      [id]: { enabled: ctx => ctx.params.item === item, run: toggle },
    } });
    const button = controls.button(node, { id, params: { item } });
    return () => { button.destroy(); panel.destroy(); };
  };
}

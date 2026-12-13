import type { ActionContext, ActionDefinition, MpuParams, PluginApi } from '../../plugin-sdk/src/types';
import { pageHash } from '../shared/page-nav';
import { isRtl } from '../shared/popover-align';
import { gcode, runGcode } from './lib/commands';
import { isManualProbeActive } from './data/printer-tracker';

/** A mounted control owns its local state while the registry owns invocation and availability. */
interface Control {
  id: string;
  viewId: string;
  element: Element;
  binding: ControlBinding;
}

/** Callbacks close over one surface; parameter values are captured when the event occurs. */
export interface ControlBinding {
  id: string;
  titleKey?: string;
  target?: 'printer' | 'view';
  params?: () => Readonly<MpuParams>;
  eventParams?: (event: Event) => Readonly<MpuParams>;
  preventDefault?: boolean;
  stopPropagation?: boolean;
  enabled?: (context: ActionContext) => boolean;
  run(context: ActionContext, signal: AbortSignal, element: Element): void | Promise<void>;
}

interface OwnerState {
  controls: Set<Control>;
  fixed: Array<() => void>;
  fixedIds: Set<string>;
}

const owners = new WeakMap<PluginApi, OwnerState>();
const MANUAL_STEPS = new Set(['1', '0.1', '0.05', '0.025', '0.01', '0.005']);

// Register every surface operation before mounting UI: registration changes the host's reactive action catalog.
const PRINTER_CONTROLS = [
  'adjust-livez-down', 'adjust-livez-up', 'apply-livez-offset', 'apply-shaper-recommendation',
  'calibrate-mesh', 'clear-mesh', 'confirm-delete-profile', 'confirm-save-config',
  'home-shaper-axes', 'load-mesh-profile', 'open-heater', 'open-mesh-page',
  'recalculate-screws', 'refresh-shaper-gallery', 'run-belts', 'run-mesh-tool',
  'run-pid', 'run-probe', 'run-shaper', 'save-profile', 'select-shaper-graph',
  'set-belts-command', 'set-belts-force-show', 'set-belts-kinematics',
  'set-force-filter', 'set-force-filter-ms', 'set-force-mains', 'set-force-mains-hz',
  'set-force-show-raw', 'set-force-window', 'set-heater-threshold',
  'set-legacy-shaper-command', 'set-mesh-base-plane', 'set-mesh-exaggeration',
  'set-mesh-interpolated', 'set-mesh-wireframe', 'set-shaper-command-x',
  'set-shaper-command-y', 'toggle-legacy-belts',
] as const;
const VIEW_CONTROLS = [
  'clear-force-trace', 'close-delete-profile', 'close-livez-popover',
  'close-mesh-tools-menu', 'close-save-config', 'close-save-profile',
  'close-save-profile-button', 'close-screws-backdrop', 'close-screws-footer',
  'close-screws-header', 'edit-mesh-profile-name', 'open-delete-profile',
  'open-livez-popover', 'open-save-config', 'open-save-profile',
  'open-shaper-chooser', 'pick-livez-chip', 'reset-mesh-clip', 'reset-mesh-zoom',
  'select-belts-run', 'select-eddy-chip', 'select-force-sensor', 'select-heater',
  'select-livez-step', 'select-page-tab', 'select-pid-heater', 'select-probe-mode',
  'select-shaper-run', 'select-widget-tab', 'set-force-mode', 'set-mesh-clip-max',
  'set-mesh-clip-min', 'set-pid-target', 'set-probe-count', 'set-shaper-axis',
  'set-shaper-freq-end', 'set-shaper-freq-start', 'set-shaper-hz-per-sec',
  'toggle-belts-help', 'toggle-belts-settings', 'toggle-chip-picker',
  'toggle-force-chart', 'toggle-force-pause', 'toggle-graphs-help',
  'toggle-heaters-help', 'toggle-heaters-settings', 'toggle-mesh-tools-menu',
  'toggle-probe-help', 'toggle-shaper-help', 'toggle-shaper-settings',
  'zoom-mesh-cell', 'zoom-mesh-context-out', 'zoom-mesh-out',
] as const;

// Actions shown by the host use the same localized labels as their UI controls.
const CONTROL_TITLES: Readonly<Record<string, string>> = {
  'apply-livez-offset': 'calibrations.liveZ.saveOffset',
  'apply-shaper-recommendation': 'calibrations.shaper.apply',
  'calibrate-mesh': 'bedMesh.map.calibrate',
  'clear-mesh': 'bedMesh.map.clear',
  'confirm-delete-profile': 'bedMesh.profiles.delete',
  'confirm-save-config': 'calibrations.saveConfig',
  'home-shaper-axes': 'calibrations.shaper.park',
  'load-mesh-profile': 'bedMesh.profiles.load',
  'open-delete-profile': 'bedMesh.profiles.delete',
  'open-heater': 'calibrations.section.heaters',
  'open-mesh-page': 'bedMesh.widget.openPage',
  'recalculate-screws': 'bedMesh.screws.recalculate',
  'refresh-shaper-gallery': 'calibrations.shaper.refreshGallery',
  'run-belts': 'calibrations.belts.run',
  'run-pid': 'calibrations.heaters.run',
  'run-probe': 'calibrations.probe.run',
  'run-shaper': 'calibrations.run',
  'save-profile': 'bedMesh.save.save',
  'select-shaper-graph': 'calibrations.shaper.gallery',
  'set-heater-threshold': 'calibrations.heaters.threshold',
  'set-mesh-base-plane': 'bedMesh.map.basePlane',
  'set-mesh-exaggeration': 'bedMesh.map.exaggeration',
  'set-mesh-interpolated': 'bedMesh.map.interpolated',
  'set-mesh-wireframe': 'bedMesh.map.wireframe',
};

/** Finds a single mounted controller in the selected view and for the selected item. */
function controlFor(api: PluginApi, context: ActionContext, id: string): Control | undefined {
  let found: Control | undefined;
  for (const control of owners.get(api)?.controls ?? []) {
    if (control.id !== id || control.viewId !== context.viewId || !control.element.isConnected) continue;
    const params = control.binding.params?.() ?? {};
    if (Object.keys(params).some(key => context.params[key] !== params[key])) continue;
    if (control.binding.enabled && !control.binding.enabled(context)) continue;
    if (found) return;
    found = control;
  }
  return found;
}

/** Opens Calibrations for the printer fixed by the host at activation. */
export function openCalibrations(_api: PluginApi, context: ActionContext): void {
  if (context.printerId) globalThis.location.hash = pageHash(context.printerId, 'calibrations');
}

/** Registers persistent keyboard operations before any page or overlay becomes visible. */
export function setupCalibrationsActions(api: PluginApi): () => void {
  const state: OwnerState = { controls: new Set(), fixed: [], fixedIds: new Set() };
  owners.set(api, state);
  const register = (definition: ActionDefinition) => {
    state.fixed.push(api.actions.register(definition));
    state.fixedIds.add(definition.id);
  };

  for (const [id, title] of Object.entries({
    'tab-mesh': 'tabMesh', 'tab-probe': 'tabProbe', 'tab-heaters': 'tabHeaters', 'tab-shaper': 'tabShaper',
  })) {
    register({ id, titleKey: `calibrations.hotkeys.${title}`,
      target: 'view', isEnabled: ctx => Boolean(controlFor(api, ctx, id)),
      execute: (ctx, signal) => { const control = controlFor(api, ctx, id);
        return control?.binding.run(ctx, signal, control.element); } });
  }
  for (const [id, side] of [['tab-left', 'left'], ['tab-right', 'right']] as const) {
    register({ id, titleKey: `calibrations.hotkeys.${side === 'left' ? 'tabLeft' : 'tabRight'}`,
      target: 'view', isEnabled: ctx => Boolean(controlFor(api, ctx, id)),
      execute: (ctx, signal) => { const control = controlFor(api, ctx, id);
        return control?.binding.run(ctx, signal, control.element); } });
  }

  const probe = (id: string, script: (ctx: ActionContext) => string | null) => {
    register({ id, titleKey: `calibrations.hotkeys.${({
      'testz-up': 'testzUp', 'testz-down': 'testzDown', 'testz-up-fine': 'testzUpFine',
      'testz-down-fine': 'testzDownFine', 'probe-accept': 'probeAccept', 'probe-abort': 'probeAbort',
    } as Record<string, string>)[id] ?? 'testzUp'}`, target: 'printer',
    isEnabled: ctx => Boolean(ctx.printerId && isManualProbeActive(ctx.printerId) && script(ctx)),
    execute: async (ctx, signal) => {
      const command = script(ctx);
      if (!ctx.printerId || !command || signal.aborted) return;
      await runGcode(api.moonrakerFor(ctx.printerId), command);
    } });
  };
  probe('testz-up', () => gcode.testz('+0.1'));
  probe('testz-down', () => gcode.testz('-0.1'));
  probe('testz-up-fine', () => gcode.testz('+0.01'));
  probe('testz-down-fine', () => gcode.testz('-0.01'));
  probe('probe-accept', () => gcode.accept);
  probe('probe-abort', () => gcode.abort);
  probe('testz-step', ctx => {
    const { step, direction } = ctx.params;
    return step && MANUAL_STEPS.has(step) && (direction === '+' || direction === '-')
      ? gcode.testz(`${direction}${step}`) : null;
  });

  for (const [ids, target] of [[PRINTER_CONTROLS, 'printer'], [VIEW_CONTROLS, 'view']] as const) {
    for (const id of ids) register({ id, target, titleKey: CONTROL_TITLES[id] ?? 'calibrations.pageTitle',
      isEnabled: ctx => Boolean(controlFor(api, ctx, id)),
      execute: (ctx, signal) => { const control = controlFor(api, ctx, id);
        return control?.binding.run(ctx, signal, control.element); } });
  }

  // The host aborts registered work when a plugin generation is replaced.
  return () => { owners.delete(api); for (const off of state.fixed) off(); };
}

/** Supplies Svelte DOM actions that connect mounted controls to one owner-scoped operation. */
export function calibrationControls(api: PluginApi) {
  function bind(element: HTMLElement, initial: ControlBinding, event: 'click' | 'change' | 'input' | 'contextmenu' | null) {
    const state = owners.get(api);
    if (!state) throw new Error('Calibrations actions were not set up');
    const view = api.actions.view(element);
    let binding = initial;
    const control: Control = { id: binding.id, viewId: view.id, element, binding };
    const add = () => {
      if (!state.fixedIds.has(binding.id)) throw new Error(`Unknown Calibrations action: ${binding.id}`);
      const target = PRINTER_CONTROLS.includes(binding.id as typeof PRINTER_CONTROLS[number]) ? 'printer' : 'view';
      if (target !== (binding.target ?? 'view')) throw new Error(`Action target changed: ${binding.id}`);
      state.controls.add(control);
      api.actions.invalidate();
    };
    const remove = () => {
      state.controls.delete(control);
      api.actions.invalidate();
    };
    add();
    const render = () => {
      // Existing Svelte disabled expressions still own controls without an availability predicate.
      if (!binding.enabled || event === 'contextmenu' ||
          !(element instanceof HTMLButtonElement || element instanceof HTMLInputElement || element instanceof HTMLSelectElement)) return;
      element.disabled = !view.state(binding.id, binding.params?.()).enabled;
    };
    const offChange = api.actions.onChange(render);
    render();
    const activate = (nativeEvent: Event) => {
      if (binding.preventDefault) nativeEvent.preventDefault();
      if (binding.stopPropagation) nativeEvent.stopPropagation();
      void view.invoke(binding.id, { ...binding.params?.(), ...binding.eventParams?.(nativeEvent) });
    };
    if (event) element.addEventListener(event, activate);
    return { update(next: ControlBinding) {
      if (next.id !== control.id || (next.target ?? 'view') !== (binding.target ?? 'view')) {
        remove(); binding = next; control.id = next.id; control.binding = next; add();
      } else { binding = next; control.binding = next; api.actions.invalidate(); }
      render();
    },
      destroy() { offChange(); if (event) element.removeEventListener(event, activate); remove(); } };
  }
  return {
    click: (element: HTMLElement, binding: ControlBinding) => bind(element, binding, 'click'),
    change: (element: HTMLElement, binding: ControlBinding) => bind(element, binding, 'change'),
    input: (element: HTMLElement, binding: ControlBinding) => bind(element, binding, 'input'),
    contextmenu: (element: HTMLElement, binding: ControlBinding) => bind(element, binding, 'contextmenu'),
    bind: (element: HTMLElement, binding: ControlBinding) => bind(element, binding, null),
  };
}

/** Maps visual arrow shortcuts through the document direction. */
export function visualTabStep(side: 'left' | 'right', tabs: readonly string[], active: string): string | null {
  if (tabs.length < 2) return null;
  const current = Math.max(0, tabs.indexOf(active));
  const step = (side === 'right') !== isRtl() ? 1 : -1;
  return tabs[(current + step + tabs.length) % tabs.length] ?? null;
}

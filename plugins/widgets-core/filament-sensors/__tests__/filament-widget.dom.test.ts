import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, ActionView, MpuParams, PluginApi } from '../../../../plugin-sdk/src/types';
import { setupWidgetsCoreActions } from '../../actions';
import FilamentWidget from '../components/widgets/Filament/FilamentWidget.svelte';
import FilamentChipPicker from '../components/chips/FilamentChipPicker.svelte';
import type { FilamentSensor, FilamentState } from '../data/use-filament.svelte';

const fixture = vi.hoisted(() => ({
  api: null as PluginApi | null,
  ready: true,
  sensors: [] as FilamentSensor[],
  states: {} as Record<string, FilamentState>,
}));

vi.mock('../../../../plugin-sdk/src/svelte/index', async () => ({
  ExtensionPoint: (await import('./helpers/OriginalExtension.svelte')).default,
  useWidget: () => fixture.api,
  usePluginApi: () => fixture.api,
  useI18n: () => ({ t: (key: string) => key }),
}));
vi.mock('../data/use-filament.svelte.ts', () => ({
  useFilament: () => ({ get sensors() { return fixture.sensors; }, get states() { return fixture.states; } }),
}));
vi.mock('../../../shared/klippy-state/use-klippy-state.svelte.ts', () => ({
  useKlippyState: () => ({ get ready() { return fixture.ready; } }),
}));

/** Host-like dispatch confirms that widget controls reach the registered Action. */
function makeApi(request: (method: string, params: Record<string, unknown>) => Promise<unknown>): PluginApi {
  const definitions = new Map<string, ActionDefinition>();
  const listeners = new Set<() => void>();
  const actionContext = (params: Readonly<MpuParams> = {}): ActionContext => ({
    printerId: 'target', pageId: null, viewId: 'filament-view', params,
  });
  const view: ActionView = {
    id: 'filament-view',
    state(id, params) { return { enabled: definitions.get(id)?.isEnabled?.(actionContext(params)) === true, busy: false }; },
    async invoke(id, params) {
      const action = definitions.get(id);
      if (!action?.isEnabled?.(actionContext(params))) return 'unavailable';
      try { await action.execute(actionContext(params), new AbortController().signal); return 'done'; }
      catch { return 'failed'; }
    },
  };
  return {
    printer: { id: 'other' },
    i18n: { t: (key: string) => key },
    moonrakerFor: (printerId: string) => { expect(printerId).toBe('target'); return { request }; },
    actions: {
      register(action: ActionDefinition) { definitions.set(action.id, action); return () => { definitions.delete(action.id); }; },
      view: () => view,
      invalidate: () => { for (const listener of listeners) listener(); },
      onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    },
  } as unknown as PluginApi;
}

afterEach(() => {
  fixture.api = null;
  fixture.ready = true;
  fixture.sensors = [];
  fixture.states = {};
  document.body.replaceChildren();
});

describe('Filament widget Action controls', () => {
  it('uses the picker section Action and preserves the chip-pick event contract', () => {
    const id = 'filament_switch_sensor runout';
    fixture.sensors = [{ id, kind: 'switch', name: 'runout' }];
    fixture.api = makeApi(async () => ({}));
    const off = setupWidgetsCoreActions(fixture.api);
    const target = document.createElement('div');
    document.body.append(target);
    const picked: string[] = [];
    target.addEventListener('mpu:chip-pick', event => {
      picked.push((event as CustomEvent<{ id: string }>).detail.id);
    });
    const component = mount(FilamentChipPicker, { target, props: { params: { placed: '[]' } } });
    try {
      flushSync();
      target.querySelector<HTMLButtonElement>('.pacc-head')!.click();
      flushSync();
      expect(target.querySelector('.pacc-head')?.getAttribute('aria-expanded')).toBe('true');
      target.querySelector<HTMLButtonElement>('.picker-item')!.click();
      expect(picked).toEqual([id]);
    } finally {
      unmount(component);
      off();
      target.remove();
    }
  });

  it('restores a checkbox when Moonraker rejects its command', async () => {
    const id = 'filament_switch_sensor runout';
    fixture.sensors = [{ id, kind: 'switch', name: 'runout' }];
    fixture.states = { [id]: { enabled: true, detected: true, isActive: true, flowComp: false, diameter: null, raw: null } };
    const request = vi.fn(async () => { throw new Error('Klipper rejected the command'); });
    fixture.api = makeApi(request);
    const off = setupWidgetsCoreActions(fixture.api);
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(FilamentWidget, { target });
    try {
      flushSync();
      const checkbox = target.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(checkbox.checked).toBe(true);
      checkbox.click();
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(checkbox.checked).toBe(true));
    } finally {
      unmount(component);
      off();
      target.remove();
    }
  });

  it('uses the captured printer and disables a disappeared sensor', async () => {
    const id = 'filament_switch_sensor runout';
    fixture.sensors = [{ id, kind: 'switch', name: 'runout' }];
    fixture.states = { [id]: { enabled: true, detected: true, isActive: true, flowComp: false, diameter: null, raw: null } };
    const request = vi.fn(async (_method: string, _params: Record<string, unknown>) => ({}));
    fixture.api = makeApi(request);
    const off = setupWidgetsCoreActions(fixture.api);
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(FilamentWidget, { target });
    try {
      flushSync();
      const checkbox = target.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      checkbox.click();
      await vi.waitFor(() => expect(request).toHaveBeenCalledWith('printer.gcode.script', {
        script: 'SET_FILAMENT_SENSOR SENSOR=runout ENABLE=0',
      }));
      fixture.sensors = [];
      fixture.api.actions.invalidate();
      expect(checkbox.disabled).toBe(true);
    } finally {
      unmount(component);
      off();
      target.remove();
    }
  });

  it('routes Hall flow compensation and reset through Actions', async () => {
    const id = 'hall_filament_width_sensor';
    fixture.sensors = [{ id, kind: 'hall', name: id }];
    fixture.states = { [id]: { enabled: true, detected: true, isActive: true, flowComp: false, diameter: 1.75, raw: 1.75 } };
    const request = vi.fn(async (_method: string, _params: Record<string, unknown>) => ({}));
    fixture.api = makeApi(request);
    const off = setupWidgetsCoreActions(fixture.api);
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(FilamentWidget, { target });
    try {
      flushSync();
      target.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!.click();
      target.querySelector<HTMLButtonElement>('.fil-reset')!.click();
      await vi.waitFor(() => expect(request.mock.calls.map((call) => call[1]?.script)).toEqual([
        'ENABLE_FILAMENT_WIDTH_SENSOR FLOW_COMPENSATION=1',
        'RESET_FILAMENT_WIDTH_SENSOR',
      ]));
    } finally {
      unmount(component);
      off();
      target.remove();
    }
  });
});

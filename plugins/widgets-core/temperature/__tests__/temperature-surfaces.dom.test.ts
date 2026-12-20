import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../../plugin-sdk/src/types';
import type { TemperatureSensor } from '../types';

const state = vi.hoisted(() => ({
  api: null as PluginApi | null,
  failTarget: false,
  ready: true,
  sent: [] as Array<[string, number]>,
  sensors: [{
    name: 'extruder', displayName: 'Extruder', kind: 'heater', color: 'red',
    temperature: 25, target: 0, power: 0, rate: 0, speed: null,
    minTemp: 5, maxTemp: 300, chartVisible: true, powerVisible: false,
  }] as TemperatureSensor[],
}));

vi.mock('../../../../plugin-sdk/src/svelte/index', () => ({
  usePluginApi: () => state.api,
}));
vi.mock('../data/use-temperature.svelte.ts', () => ({
  useTemperatureData: () => ({
    get sensors() { return state.sensors; }, get connected() { return state.ready; },
    get klippyState() { return state.ready ? 'ready' : 'error'; },
    holdMinutes: {}, holdStatus: () => ({ phase: 'off', remainingMs: null }),
  }),
  useTemperaturePrefs: () => ({ columns: { hold: false } }),
  withTemperatureCore: async (_api: unknown, _printerId: string, operation: (core: unknown) => unknown) =>
    operation({
      get sensors() { return state.sensors; }, get connected() { return state.ready; },
      get klippyState() { return state.ready ? 'ready' : 'error'; }, holdMinutes: {},
      async setTarget(name: string, target: number) {
        state.sent.push([name, target]);
        if (state.failTarget) throw new Error('offline');
      },
    }),
}));
vi.mock('../../../shared/klippy-state/use-klippy-state.svelte', () => ({
  useKlippyState: () => ({ get state() { return state.ready ? 'ready' : 'error'; } }),
}));

import TemperatureChip from '../components/chips/TemperatureChip.svelte';
import TemperatureChipPicker from '../components/chips/TemperatureChipPicker.svelte';
import { fakeTemperatureActions } from './helpers/fake-actions';

/** Mount a chip surface with the real Action registry and a controlled sensor. */
function fixture(component: typeof TemperatureChip | typeof TemperatureChipPicker, params: Record<string, string>) {
  state.failTarget = false;
  state.ready = true;
  state.sent = [];
  const fake = fakeTemperatureActions(() => 'temperature-dom-printer');
  const api = {
    printer: { id: 'temperature-dom-printer' }, i18n: { t: (key: string) => key },
    actions: fake.actions, onPrinterChange: () => () => {},
  } as unknown as PluginApi;
  state.api = api;
  const offActions = fake.setup(api);
  const target = document.createElement('div');
  document.body.append(target);
  const mounted = component === TemperatureChip
    ? mount(TemperatureChip, { target, props: { params } })
    : mount(TemperatureChipPicker, { target, props: { params } });
  flushSync();
  return { target, stop: () => { unmount(mounted); offActions(); target.remove(); state.api = null; } };
}

describe('Temperature chip surfaces', () => {
  it('keeps target editor open on failure and routes Enter and Escape through view actions', async () => {
    const view = fixture(TemperatureChip, { chipId: 'extruder' });
    try {
      const chip = view.target.querySelector('.chip') as HTMLElement;
      chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await vi.waitFor(() => { flushSync(); expect(view.target.querySelector('.chip-popover')).not.toBeNull(); });
      state.failTarget = true;
      const input = view.target.querySelector('.chip-popover input[type="number"]') as HTMLInputElement;
      input.value = '190';
      (view.target.querySelector('.chip-popover form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(state.sent).toEqual([['extruder', 190]]));
      flushSync();
      expect(view.target.querySelector('.chip-popover')).not.toBeNull();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await vi.waitFor(() => { flushSync(); expect(view.target.querySelector('.chip-popover')).toBeNull(); });
    } finally { view.stop(); }
  });

  it('accepts a zero off target below Klipper minimum and closes after success', async () => {
    const view = fixture(TemperatureChip, { chipId: 'extruder' });
    try {
      (view.target.querySelector('.chip') as HTMLElement).click();
      await vi.waitFor(() => { flushSync(); expect(view.target.querySelector('.chip-popover')).not.toBeNull(); });
      const input = view.target.querySelector('.chip-popover input[type="number"]') as HTMLInputElement;
      expect(input.min).toBe('0');
      input.value = '0';
      (view.target.querySelector('.chip-popover form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await vi.waitFor(() => { flushSync(); expect(view.target.querySelector('.chip-popover')).toBeNull(); });
      expect(state.sent).toEqual([['extruder', 0]]);
    } finally { view.stop(); }
  });

  it('selects an available sensor through the picker action', async () => {
    const view = fixture(TemperatureChipPicker, {});
    const picked: string[] = [];
    view.target.addEventListener('mpu:chip-pick', event => picked.push((event as CustomEvent<{ id: string }>).detail.id));
    try {
      (view.target.querySelector('.pacc-head') as HTMLButtonElement).click();
      await vi.waitFor(() => { flushSync(); expect((view.target.querySelector('.pacc-head') as HTMLButtonElement).getAttribute('aria-expanded')).toBe('true'); });
      (view.target.querySelector('.picker-item') as HTMLButtonElement).click();
      await vi.waitFor(() => expect(picked).toEqual(['extruder']));
    } finally { view.stop(); }
  });
});

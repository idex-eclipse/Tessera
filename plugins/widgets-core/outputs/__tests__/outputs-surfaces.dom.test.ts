import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../../plugin-sdk/src/types';

const state = vi.hoisted(() => ({
  api: null as PluginApi | null,
  ids: [] as string[],
  commits: [] as Array<[string, number]>,
  result: 'done' as 'done' | 'failed',
  ready: true,
  items: [
    { id: 'output_pin light', kind: 'output_pin', name: 'light', label: 'Light', min: 0, max: 1,
      step: 1, decimals: 0, readOnly: false, pwm: false },
    { id: 'heater_fan hotend', kind: 'heater_fan', name: 'hotend', label: 'Hotend', min: 0, max: 1,
      step: 0.01, decimals: 0, readOnly: true },
  ],
}));

vi.mock('../../../../plugin-sdk/src/svelte/index', async () => ({
  useWidget: () => state.api,
  usePluginApi: () => state.api,
  useI18n: () => ({ t: (key: string) => key }),
  ExtensionPoint: (await import('../../leds/__tests__/ext-point-stub.svelte')).default,
}));
vi.mock('../data/use-outputs.svelte.ts', () => ({
  useOutputs: () => ({ get items() { return state.items; }, values: { 'output_pin light': 1, 'heater_fan hotend': 0.4 } }),
}));
vi.mock('../../../shared/klippy-state/use-klippy-state.svelte', () => ({
  useKlippyState: () => ({ get ready() { return state.ready; }, get state() { return state.ready ? 'ready' : 'error'; } }),
}));
vi.mock('../../../shared/klippy-state/use-klippy-state.svelte.ts', () => ({
  useKlippyState: () => ({ get ready() { return state.ready; }, get state() { return state.ready ? 'ready' : 'error'; } }),
}));
vi.mock('../../../shared/accordion/use-accordion-state.svelte.ts', () => ({
  useAccordionState: () => ({ isOpen: () => true, toggle: () => {} }),
}));
vi.mock('../../../shared/accordion/SectionAccordion.svelte', async () => ({
  default: (await import('./section-stub.svelte')).default,
}));
vi.mock('../../../shared/responsive/observe-widget-box', () => ({ observeWidgetBox: () => {} }));
vi.mock('../actions', () => ({
  invokeOutputsAction: async (_api: unknown, _el: unknown, id: string, run: () => unknown,
    params?: Record<string, string>, enabled?: (context: { params: Record<string, string> }) => boolean) => {
    if (enabled?.({ params: params ?? {} }) === false) return 'unavailable';
    state.ids.push(id);
    await run();
    return 'done';
  },
  createOutputCommitter: () => ({
    commit: async (id: string, value: number) => {
      state.ids.push('outputs-set-value');
      state.commits.push([id, value]);
      return state.result;
    },
    dispose: () => {},
  }),
  outputsControls: () => ({
    button: (node: HTMLButtonElement, binding: { id: string; params?: Record<string, string>; run: (context: { params: Record<string, string> }) => unknown }) => {
      const click = () => { state.ids.push(binding.id); void binding.run({ params: binding.params ?? {} }); };
      node.addEventListener('click', click);
      return { destroy: () => node.removeEventListener('click', click) };
    },
  }),
}));

import OutputsWidget from '../components/widgets/Outputs/OutputsWidget.svelte';
import OutputChip from '../components/chips/OutputChip.svelte';
import OutputChipPicker from '../components/chips/OutputChipPicker.svelte';

/** Mount a built-in Outputs surface with the same owner API shape. */
function fixture(component: typeof OutputsWidget | typeof OutputChip | typeof OutputChipPicker, chipId = 'output_pin light') {
  state.ids = [];
  state.commits = [];
  const api = {
    printer: { id: 'outputs-target' }, i18n: { t: (key: string) => key },
    actions: { invalidate: () => {} }, onPrinterChange: () => () => {},
  } as unknown as PluginApi;
  state.api = api;
  const target = document.createElement('div');
  document.body.append(target);
  const mounted = component === OutputChip
    ? mount(OutputChip, { target, props: { params: { chipId } } })
    : component === OutputChipPicker
      ? mount(OutputChipPicker, { target, props: { params: {} } })
      : mount(OutputsWidget, { target });
  flushSync();
  return { target, stop: () => { unmount(mounted); target.remove(); state.api = null; } };
}

describe('Outputs mounted controls', () => {
  it('routes widget sections, slider commits and resets through actions', () => {
    const f = fixture(OutputsWidget);
    try {
      (f.target.querySelector('.section-head') as HTMLButtonElement).click();
      (f.target.querySelector('.sf-reset') as HTMLButtonElement).click();
      (f.target.querySelector('.sf-host') as HTMLElement).dispatchEvent(new CustomEvent('mpu:slider-commit', {
        bubbles: true, detail: { value: 1 },
      }));
      expect(state.ids).toContain('outputs-toggle-section');
      expect(state.commits).toEqual([['output_pin light', 0], ['output_pin light', 1]]);
    } finally { f.stop(); }
  });

  it('uses local chip keys and keeps the popover open after a failed preset', async () => {
    const f = fixture(OutputChip);
    try {
      const chip = f.target.querySelector('.chip') as HTMLElement;
      chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      flushSync();
      expect(state.ids).toContain('outputs-open-chip');
      state.result = 'failed';
      (f.target.querySelector('.preset-btn') as HTMLButtonElement).click();
      await Promise.resolve();
      flushSync();
      expect(state.ids).toContain('outputs-set-value');
      expect(f.target.querySelector('.chip-popover')).not.toBeNull();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      flushSync();
      expect(state.ids).toContain('outputs-close-chip');
      expect(f.target.querySelector('.chip-popover')).toBeNull();
    } finally { state.result = 'done'; f.stop(); }
  });

  it('keeps fractional presets for a scaled PWM pin with a step above one', async () => {
    const previous = state.items;
    state.items = [...previous, { id: 'output_pin scaled', kind: 'output_pin', name: 'scaled',
      label: 'Scaled', min: 0, max: 250, step: 2.5, decimals: 1, readOnly: false, pwm: true }];
    const f = fixture(OutputChip, 'output_pin scaled');
    try {
      (f.target.querySelector('.chip') as HTMLElement).click();
      flushSync();
      (f.target.querySelectorAll('.preset-btn')[1] as HTMLButtonElement).click();
      await Promise.resolve();
      expect(state.commits).toEqual([['output_pin scaled', 62.5]]);
    } finally { f.stop(); state.items = previous; }
  });

  it('keeps automatic fans read-only and blocks chip controls without Klippy', () => {
    const automatic = fixture(OutputChip, 'heater_fan hotend');
    try {
      (automatic.target.querySelector('.chip') as HTMLElement).click();
      flushSync();
      expect(automatic.target.querySelector('.pop-info')).not.toBeNull();
      expect(automatic.target.querySelector('.preset-btn')).toBeNull();
      expect(state.commits).toEqual([]);
    } finally { automatic.stop(); }

    state.ready = false;
    const unavailable = fixture(OutputChip);
    try {
      (unavailable.target.querySelector('.chip') as HTMLElement).click();
      flushSync();
      expect(unavailable.target.querySelector('.chip-popover')).toBeNull();
      expect(state.ids).not.toContain('outputs-open-chip');
    } finally { unavailable.stop(); state.ready = true; }
  });

  it('uses view actions for picker sections and the selection event', () => {
    const f = fixture(OutputChipPicker);
    const picks: string[] = [];
    f.target.addEventListener('mpu:chip-pick', event => {
      picks.push((event as CustomEvent<{ id: string }>).detail.id);
    });
    try {
      (f.target.querySelector('.pacc-head') as HTMLButtonElement).click();
      flushSync();
      (f.target.querySelector('.picker-item') as HTMLButtonElement).click();
      expect(state.ids).toContain('outputs-toggle-picker-section');
      expect(state.ids).toContain('outputs-pick-chip');
      expect(picks).toEqual(['output_pin light']);
    } finally { f.stop(); }
  });
});

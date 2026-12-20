import { mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../../plugin-sdk/src/types';
import { runLimitCommand, type LimitsStore } from '../data/use-limits.svelte';
import LimitsStoreProbe from './limits-store-probe.svelte';

describe('Limits printer commands', () => {
  it('uses the captured printer, exact Klipper fields and real request result', async () => {
    let activeId = 'limits-target';
    const scripts: string[] = [];
    let fail = false;
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'printer.objects.query' && 'configfile' in (params?.objects as object)) {
        return { status: { configfile: { settings: { printer: {
          max_velocity: 200, max_accel: 3000, square_corner_velocity: 5,
          // Omitting minimum_cruise_ratio exercises Klipper's documented 0.5 fallback.
        } } } } };
      }
      if (method === 'printer.objects.query') return { status: { toolhead: {} } };
      if (method === 'printer.gcode.script') {
        if (fail) throw new Error('Rejected limits command');
        scripts.push(String(params?.script));
      }
      return {};
    });
    const handle = {
      request, subscribe: () => () => {}, onReady: () => () => {}, onNotify: () => () => {},
    };
    const moonrakerFor = vi.fn((id: string) => {
      if (id !== 'limits-target') throw new Error('Command changed printer');
      return handle;
    });
    const api = {
      get printer() { return { id: activeId }; },
      moonrakerFor, onPrinterChange: () => () => {}, onPrintersChange: () => () => {},
    } as unknown as PluginApi;
    let store: LimitsStore | null = null;
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(LimitsStoreProbe, {
      target, props: { api, onStore: (value: LimitsStore) => { store = value; } },
    });
    try {
      await vi.waitFor(() => expect(store?.meta.ready).toBe(true));
      expect(store!.meta.defaults.mcr).toBe(0.5);
      activeId = 'another-printer';
      const signal = new AbortController().signal;
      await runLimitCommand(api, 'limits-target', 'velocity', 125, signal);
      await runLimitCommand(api, 'limits-target', 'accel', 2400, signal);
      await runLimitCommand(api, 'limits-target', 'scv', 0, signal);
      await runLimitCommand(api, 'limits-target', 'mcr', store!.meta.defaults.mcr, signal);
      expect(scripts).toEqual([
        'SET_VELOCITY_LIMIT VELOCITY=125',
        'SET_VELOCITY_LIMIT ACCEL=2400',
        'SET_VELOCITY_LIMIT SQUARE_CORNER_VELOCITY=0',
        'SET_VELOCITY_LIMIT MINIMUM_CRUISE_RATIO=0.5',
      ]);
      expect(moonrakerFor).toHaveBeenCalledWith('limits-target');

      await runLimitCommand(api, 'limits-target', 'mcr', 1.5, signal);
      await runLimitCommand(api, 'limits-target', 'velocity', Number.NaN, signal);
      const cancelled = new AbortController();
      cancelled.abort();
      await runLimitCommand(api, 'limits-target', 'velocity', 150, cancelled.signal);
      expect(scripts).toHaveLength(4);

      fail = true;
      await expect(runLimitCommand(api, 'limits-target', 'velocity', 150, signal))
        .rejects.toThrow('Rejected limits command');
    } finally { unmount(component); target.remove(); }
  });

  it('does not send a command while configuration defaults are unavailable', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'printer.objects.query') throw new Error('Config unavailable');
      return {};
    });
    const api = {
      printer: { id: 'limits-unavailable' },
      moonrakerFor: () => ({
        request, subscribe: () => () => {}, onReady: () => () => {}, onNotify: () => () => {},
      }),
      onPrinterChange: () => () => {}, onPrintersChange: () => () => {},
    } as unknown as PluginApi;
    let store: LimitsStore | null = null;
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(LimitsStoreProbe, {
      target, props: { api, onStore: (value: LimitsStore) => { store = value; } },
    });
    try {
      await vi.waitFor(() => expect(request).toHaveBeenCalledWith('printer.objects.query', {
        objects: { configfile: ['settings'] },
      }));
      await new Promise(resolve => setTimeout(resolve, 0));
      await vi.waitFor(() => expect(store?.meta.ready).toBe(false));
      await runLimitCommand(api, 'limits-unavailable', 'velocity', 150, new AbortController().signal);
      expect(request).not.toHaveBeenCalledWith('printer.gcode.script', expect.anything());
    } finally { unmount(component); target.remove(); }
  });
});

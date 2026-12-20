import { mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../../plugin-sdk/src/types';
import { runLedCommand, type LedsStore } from '../data/use-leds.svelte';
import LedStoreProbe from './led-store-probe.svelte';

describe('LED printer commands', () => {
  it('uses the captured printer, selected pixel and reported request result', async () => {
    const ledId = 'neopixel case';
    const targetId = 'led-action-target';
    let activeId = targetId;
    let failTemplate = false;
    const scripts: string[] = [];
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'printer.objects.list') return { objects: [ledId] };
      if (method === 'printer.objects.query' && 'configfile' in (params?.objects as object)) {
        return { status: { configfile: { settings: {
          [ledId]: { chain_count: 2 },
          'display_template blink': { text: '1,0,0,0' },
        } } } };
      }
      if (method === 'printer.objects.query') return { status: {
        [ledId]: { color_data: [[0, 0, 0, 0], [0, 0, 0, 0]] },
      } };
      if (method === 'printer.gcode.script') {
        if (failTemplate && String(params?.script).includes('TEMPLATE=blink')) throw new Error('Rejected LED template');
        scripts.push(String(params?.script));
      }
      return {};
    });
    const handle = {
      request,
      subscribe: () => () => {},
      onReady: () => () => {},
      onNotify: () => () => {},
    };
    const moonrakerFor = vi.fn((id: string) => {
      if (id !== targetId) throw new Error('Command changed printer');
      return handle;
    });
    const api = {
      get printer() { return { id: activeId }; },
      moonrakerFor,
      settingsFor: () => ({ get: () => null, onChange: () => () => {}, set: () => {} }),
      onPrintersChange: () => () => {},
    } as unknown as PluginApi;
    let store: LedsStore | null = null;
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(LedStoreProbe, {
      target, props: { api, onStore: (value: LedsStore) => { store = value; } },
    });
    try {
      await vi.waitFor(() => expect(store?.items).toHaveLength(1));
      activeId = 'another-printer';
      const signal = new AbortController().signal;
      await runLedCommand(api, targetId, 'set-color', {
        ledId, indices: '[1]', color: '[1,0,0,0]',
      }, signal);
      expect(scripts.at(-1)).toContain('SET_LED LED=case RED=1 GREEN=0 BLUE=0 INDEX=2 TRANSMIT=1');
      expect(moonrakerFor).toHaveBeenCalledWith(targetId);

      const beforeInvalid = scripts.length;
      await runLedCommand(api, targetId, 'set-color', {
        ledId, indices: '[99]', color: '[0,1,0,0]',
      }, signal);
      const cancelled = new AbortController();
      cancelled.abort();
      await runLedCommand(api, targetId, 'toggle', { ledId }, cancelled.signal);
      expect(scripts).toHaveLength(beforeInvalid);

      failTemplate = true;
      await expect(runLedCommand(api, targetId, 'set-template', {
        ledId, indices: '[1]', templateName: 'blink', templateParams: '{}',
      }, signal)).rejects.toThrow('Rejected LED template');
      expect(store!.assignedTemplate(ledId, [1])).toBeNull();
    } finally { unmount(component); target.remove(); }
  });
});

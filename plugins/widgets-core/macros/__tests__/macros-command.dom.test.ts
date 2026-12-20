import { mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import type { ActionContext, PluginApi } from '../../../../plugin-sdk/src/types';
import { executeMacroRun, executeMacroSetting } from '../actions';
import { type MacrosStore } from '../data/use-macros.svelte';
import MacrosStoreProbe from './macros-store-probe.svelte';

describe('Macros printer actions', () => {
  it('uses the captured printer, typed values and per-printer settings', async () => {
    let activeId = 'macros-target';
    let fail = false;
    let failSettings = false;
    const scripts: string[] = [];
    const saved: unknown[] = [];
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'printer.objects.list') return { objects: ['gcode_macro HELLO', 'gcode_macro ASK'] };
      if (method === 'printer.gcode.help') return {};
      if (method === 'printer.objects.query') return { status: { configfile: { config: {
        'gcode_macro HELLO': { gcode: 'RESPOND MSG={params.NAME|default("world")}' },
        'gcode_macro ASK': { gcode: 'RESPOND MSG={params.COUNT|int}' },
      } } } };
      if (method === 'printer.gcode.script') {
        if (fail) throw new Error('Rejected macro');
        scripts.push(String(params?.script));
      }
      return {};
    });
    const handle = {
      request, subscribe: () => () => {}, onReady: () => () => {}, onNotify: () => () => {},
    };
    const moonrakerFor = vi.fn((id: string) => {
      if (id !== 'macros-target') throw new Error('Changed printer');
      return handle;
    });
    const settingsFor = vi.fn((id: string) => {
      if (id !== 'macros-target') throw new Error('Changed settings printer');
      return { get: () => undefined, set: (_key: string, value: unknown) => {
        if (failSettings) throw new Error('Settings rejected');
        saved.push(value);
      }, onChange: () => () => {} };
    });
    const api = {
      get printer() { return { id: activeId }; }, moonrakerFor, settingsFor,
      onPrinterChange: () => () => {}, onPrintersChange: () => () => {},
    } as unknown as PluginApi;
    let store: MacrosStore | null = null;
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(MacrosStoreProbe, {
      target, props: { api, printerId: 'macros-target', onStore: (value: MacrosStore) => { store = value; } },
    });
    const context = (params: Record<string, string>): ActionContext => ({
      printerId: 'macros-target', pageId: null, viewId: 'macros-view', params,
    });
    try {
      await vi.waitFor(() => expect(store?.liveNames).toContain('HELLO'));
      activeId = 'other-printer';
      const signal = new AbortController().signal;
      await executeMacroRun(api, context({ name: 'HELLO', values: '{"NAME":"two words"}', validate: 'true' }), signal);
      expect(scripts).toEqual(['HELLO NAME="two words"']);
      await executeMacroRun(api, context({ name: 'ASK', values: '{}', validate: 'false' }), signal);
      expect(scripts.at(-1)).toBe('ASK');
      await expect(executeMacroRun(api, context({ name: 'ASK', values: '{"COUNT":"bad"}', validate: 'true' }), signal))
        .rejects.toThrow('invalid');
      expect(scripts).toHaveLength(2);

      await executeMacroSetting(api, context({ name: 'HELLO', value: 'Greeting' }), signal, 'macros-set-alias');
      expect(store!.itemOf('HELLO').alias).toBe('Greeting');
      expect(saved.length).toBeGreaterThan(0);
      expect(settingsFor).toHaveBeenCalledWith('macros-target');
      expect(moonrakerFor).toHaveBeenCalledWith('macros-target');

      failSettings = true;
      await expect(executeMacroSetting(api, context({ name: 'HELLO', value: 'Changed' }), signal, 'macros-set-alias'))
        .rejects.toThrow('Settings rejected');
      expect(store!.itemOf('HELLO').alias).toBe('Greeting');
      failSettings = false;

      fail = true;
      await expect(executeMacroRun(api, context({ name: 'HELLO', values: '{}' }), signal))
        .rejects.toThrow('Rejected macro');
      const cancelled = new AbortController();
      cancelled.abort();
      await executeMacroRun(api, context({ name: 'HELLO', values: '{}' }), cancelled.signal);
      expect(scripts).toHaveLength(2);
    } finally { unmount(component); target.remove(); }
  });
});

import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginApi } from '../../../plugin-sdk/src/types';
import { configRestartMonitor } from '../../shared/file-table/config-restart-monitor';
import { CONFIG_FLEET_TAGS } from '../lib/fleet-index';
import { editorSessions } from '../state/editor-session.svelte';
import ConfigTestApi from './helpers/ConfigTestApi.svelte';

afterEach(() => {
  for (const id of Object.keys(editorSessions)) delete editorSessions[id];
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.useRealTimers();
});

describe('Config Fleet publication', () => {
  it('publishes each printer state from the persistent overlay and retracts it after recovery', async () => {
    vi.useFakeTimers();
    const callbacks = new Map<string, () => void>();
    const target = {
      onNotify: (event: string, callback: () => void) => {
        callbacks.set(event, callback);
        return () => callbacks.delete(event);
      },
      subscribe: (_objects: unknown, callback: (delta: unknown) => void) => {
        callback({ webhooks: { state: 'ready' } });
        return () => {};
      },
      request: async () => ({ state: 'ready' }),
    };
    const publish = vi.fn();
    const retract = vi.fn();
    const api = {
      printer: { id: 'config-fleet-active-p2' },
      printers: [{ id: 'config-fleet-p1' }, { id: 'config-fleet-active-p2' }],
      moonrakerFor: () => target,
      onPrintersChange: () => () => {},
      fleet: { publish, retract },
      notifications: { push: vi.fn() },
      i18n: { t: (key: string) => key },
    } as unknown as PluginApi;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const component = mount(ConfigTestApi, { target: host, props: { api, surface: 'restart' } });
    flushSync();

    // The editor belongs to p1 even though the active printer tab is p2.
    editorSessions['config-fleet-p1'] = {
      tabs: [{
        id: 'config/notes.txt', ref: { root: 'config', path: 'notes.txt', isDir: false },
        kind: 'text', content: 'new', saved: 'old', readonly: false, loading: false,
      }],
      activeId: 'config/notes.txt', expanded: false, busy: false, closePrompt: false,
      tabCloseId: null, error: null, moonrakerRestartPending: false,
    };
    flushSync();
    expect(publish).toHaveBeenCalledWith('config-fleet-p1', {
      tags: [CONFIG_FLEET_TAGS.unsaved], searchText: '',
    });
    expect(publish).not.toHaveBeenCalledWith('config-fleet-active-p2', expect.anything());

    editorSessions['config-fleet-p1']!.tabs[0]!.saved = 'new';
    configRestartMonitor('config-fleet-p1', target as unknown as ReturnType<PluginApi['moonrakerFor']>).markRestartNeeded();
    flushSync();
    expect(publish).toHaveBeenLastCalledWith('config-fleet-p1', {
      tags: [CONFIG_FLEET_TAGS.restart], searchText: '',
    });
    callbacks.get('notify_klippy_started')?.();
    callbacks.get('notify_klippy_ready')?.();
    flushSync();
    expect(retract).toHaveBeenCalledWith('config-fleet-p1');
    await unmount(component);
  });
});

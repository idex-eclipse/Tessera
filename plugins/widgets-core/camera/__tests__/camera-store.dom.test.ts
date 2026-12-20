import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it } from 'vitest';

import type { PluginApi } from '../../../../plugin-sdk/src/types';
import CameraStoreProbe from './helpers/CameraStoreProbe.svelte';
import type { CamerasStore, WebcamItem } from '../data/use-cameras.svelte';

const camera: WebcamItem = {
  uid: '', source: 'database', name: 'Nozzle', location: 'printer', service: 'mjpegstreamer',
  target_fps: 15, target_fps_idle: 5, stream_url: '/stream', snapshot_url: '/snapshot',
  rotation: 0, flip_horizontal: false, flip_vertical: false, enabled: true,
};

describe('Camera store printer ownership', () => {
  it('finishes a save on the original printer without closing a newer dialog', async () => {
    let activeId = 'camera-action-test-a';
    const listeners: { printer: ((printer: { id: string }) => void) | null } = { printer: null };
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const calls: Array<{ printerId: string; method: string }> = [];
    const api = {
      get printer() { return { id: activeId }; },
      printers: [{ id: 'camera-action-test-a' }, { id: 'camera-action-test-b' }],
      settingsFor: () => ({ get: () => null, set: () => {}, onChange: () => () => {} }),
      onPrinterChange(callback: (printer: { id: string }) => void) { listeners.printer = callback; return () => { listeners.printer = null; }; },
      onPrintersChange: () => () => {},
      moonrakerFor(printerId: string) {
        return {
          onReady: () => () => {}, onNotify: () => () => {},
          request(method: string) {
            calls.push({ printerId, method });
            return method === 'server.webcams.post_item' ? pending : Promise.resolve({ webcams: [] });
          },
        };
      },
    } as unknown as PluginApi;
    const target = document.createElement('div');
    document.body.append(target);
    let store!: CamerasStore;
    const component = mount(CameraStoreProbe, { target, props: { api, onReady: (value: CamerasStore) => { store = value; } } });
    try {
      flushSync();
      store.openAdd();
      const save = store.saveCamera(camera, true, 'camera-action-test-a');
      expect(calls).toContainEqual({ printerId: 'camera-action-test-a', method: 'server.webcams.post_item' });
      activeId = 'camera-action-test-b';
      listeners.printer?.({ id: activeId });
      store.openAdd();
      finish();
      await save;
      expect(store.dialog).toEqual({ mode: 'add' });
      expect(calls).not.toContainEqual({ printerId: 'camera-action-test-b', method: 'server.webcams.post_item' });
    } finally {
      store.closeDialog();
      unmount(component);
      target.remove();
    }
  });
});

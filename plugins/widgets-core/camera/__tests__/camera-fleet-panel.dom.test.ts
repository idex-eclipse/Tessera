import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActionDefinition, MpuParams, PluginApi } from '../../../../plugin-sdk/src/types.ts';
import CameraPanel from '../components/fleet/CameraPanel.svelte';
import { setupCameraActions } from '../actions';

const fixture = vi.hoisted(() => ({
  camera: {
    uid: 'front', name: 'Front', service: 'mjpegstreamer', stream_url: '/front', snapshot_url: '/snapshot', enabled: true,
  },
  rear: {
    uid: 'rear', name: 'Rear', service: 'mjpegstreamer', stream_url: '/rear', snapshot_url: '/rear-snapshot', enabled: true,
  },
  two: false,
}));

vi.mock('../../../../plugin-sdk/src/svelte/index', () => ({
  useWidget: () => null,
  useI18n: () => ({ t: (key: string) => key }),
}));

vi.mock('../data/use-cameras.svelte.ts', () => ({
  useCameras: () => ({ enabled: fixture.two ? [fixture.camera, fixture.rear] : [fixture.camera], active: fixture.camera }),
}));

afterEach(() => { fixture.two = false; vi.unstubAllGlobals(); document.body.replaceChildren(); });

describe('Fleet camera panel', () => {
  it('switches the Fleet card camera through its view action', async () => {
    fixture.two = true;
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('Image', function makeImage() { return document.createElement('img'); });
    const definitions = new Map<string, ActionDefinition>();
    const context = (params: Readonly<MpuParams> = {}) => ({ printerId: 'target', pageId: null, viewId: 'fleet-view', params });
    const view = {
      id: 'fleet-view',
      state(id: string, params?: Readonly<MpuParams>) { return { enabled: definitions.get(id)?.isEnabled?.(context(params)) === true, busy: false }; },
      async invoke(id: string, params?: Readonly<MpuParams>) {
        const action = definitions.get(id);
        if (!action?.isEnabled?.(context(params))) return 'unavailable';
        await action.execute(context(params), new AbortController().signal);
        return 'done';
      },
    };
    const api = {
      printer: { id: 'other' },
      moonrakerFor: () => ({ httpBaseUrl: 'http://printer.local:7125' }),
      fleet: { publish: vi.fn(), retract: vi.fn() },
      actions: {
        register(action: ActionDefinition) { definitions.set(action.id, action); return () => { definitions.delete(action.id); }; },
        view: () => view, invalidate: () => {}, onChange: () => () => {},
      },
    } as unknown as PluginApi;
    const off = setupCameraActions(api);
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(CameraPanel, { target, props: { mpuApi: api, mpuParams: { printerId: 'target' } } });
    try {
      flushSync();
      const tabs = target.querySelectorAll<HTMLButtonElement>('.cam-tab');
      expect(tabs).toHaveLength(2);
      tabs[1]!.click();
      flushSync();
      expect(tabs[1]!.classList.contains('active')).toBe(true);
    } finally {
      unmount(component);
      off();
      target.remove();
    }
  });

  it('publishes and retracts the failure tag independently of its visible stream', async () => {
    const images: HTMLImageElement[] = [];
    vi.stubGlobal('Image', function makeImage() {
      const image = document.createElement('img');
      images.push(image);
      return image;
    });
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    });
    const publish = vi.fn();
    const retract = vi.fn();
    const api = {
      printer: { id: 'other' },
      moonrakerFor: () => ({ httpBaseUrl: 'http://printer.local:7125' }),
      fleet: { publish, retract },
      // The panel publishes selection availability when its camera list changes.
      actions: { invalidate: vi.fn() },
    } as unknown as PluginApi;
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(CameraPanel, {
      target,
      props: { mpuApi: api, mpuParams: { printerId: 'target' } },
    });
    try {
      await Promise.resolve();
      flushSync();
      expect(images).toHaveLength(1);
      expect(images[0]!.getAttribute('src')).toBe('http://printer.local/front');
      images[0]!.dispatchEvent(new Event('error'));
      flushSync();
      expect(publish).toHaveBeenCalledWith('target', {
        tags: [expect.objectContaining({ id: 'camera-stream-unavailable' })],
        searchText: '',
      });
    } finally {
      unmount(component);
      expect(retract).toHaveBeenCalledWith('target');
      target.remove();
    }
  });
});

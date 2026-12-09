import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../../plugin-sdk/src/types.ts';
import CameraPanel from '../components/fleet/CameraPanel.svelte';

const fixture = vi.hoisted(() => ({
  camera: {
    uid: 'front', name: 'Front', service: 'mjpegstreamer', stream_url: '/front', snapshot_url: '/snapshot', enabled: true,
  },
}));

vi.mock('../../../../plugin-sdk/src/svelte/index', () => ({
  useWidget: () => null,
  useI18n: () => ({ t: (key: string) => key }),
}));

vi.mock('../data/use-cameras.svelte.ts', () => ({
  useCameras: () => ({ enabled: [fixture.camera], active: fixture.camera }),
}));

afterEach(() => vi.unstubAllGlobals());

describe('Fleet camera panel', () => {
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

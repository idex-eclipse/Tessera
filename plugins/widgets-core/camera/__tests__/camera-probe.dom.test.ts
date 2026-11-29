import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WebcamItem } from '../data/use-cameras.svelte.ts';
import { startCameraProbes } from '../data/camera-probe.ts';

const front = {
  uid: 'front', name: 'Front', service: 'mjpegstreamer', stream_url: '/front', snapshot_url: '/front/snapshot', enabled: true,
} as WebcamItem;
const rear = {
  uid: 'rear', name: 'Rear', service: 'mjpegstreamer-adaptive', stream_url: '/rear', snapshot_url: '/rear/snapshot', enabled: true,
} as WebcamItem;

let images: HTMLImageElement[] = [];
const NativeImage = globalThis.Image;

beforeEach(() => {
  vi.useFakeTimers();
  images = [];
  // Return real DOM images so the probe's release path still sees HTMLImageElement.
  vi.stubGlobal('Image', function makeImage() {
    const image = document.createElement('img');
    images.push(image);
    return image;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.stubGlobal('Image', NativeImage);
});

describe('Fleet camera probes', () => {
  it('reports any failing camera, clears it on a later first frame, and stops at teardown', () => {
    const changes: string[][] = [];
    const stop = startCameraProbes([front, rear], (failed) => changes.push(failed.map((camera) => camera.name)));
    expect(images.map((image) => image.getAttribute('src'))).toEqual(['/front', '/rear/snapshot']);
    images[0]!.dispatchEvent(new Event('error'));
    images[1]!.dispatchEvent(new Event('load'));
    expect(changes).toEqual([['Front']]);
    vi.advanceTimersByTime(10000);
    images[2]!.dispatchEvent(new Event('load'));
    expect(changes.at(-1)).toEqual([]);
    stop();
    vi.advanceTimersByTime(60000);
    expect(images).toHaveLength(3);
  });

  it('times out stalled streams and ignores opaque camera services', () => {
    const changes: string[][] = [];
    const iframe = { ...front, uid: 'iframe', service: 'iframe' };
    const webrtc = { ...front, uid: 'webrtc', service: 'webrtc-camera' };
    const stop = startCameraProbes([front, iframe, webrtc], (failed) => changes.push(failed.map((camera) => camera.name)));
    expect(images).toHaveLength(1);
    vi.advanceTimersByTime(8000);
    expect(changes).toEqual([['Front']]);
    stop();
  });

  it('checks the first video frame for HLS and retries after playback errors', () => {
    const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const changes: string[][] = [];
    const hls = { ...front, service: 'hlsstream' };
    const stop = startCameraProbes([hls], (failed) => changes.push(failed.map((camera) => camera.name)));
    try {
      const first = load.mock.instances[0] as unknown as HTMLVideoElement;
      first.dispatchEvent(new Event('error'));
      expect(changes).toEqual([['Front']]);
      vi.advanceTimersByTime(10000);
      const second = load.mock.instances[1] as unknown as HTMLVideoElement;
      second.dispatchEvent(new Event('loadeddata'));
      expect(changes.at(-1)).toEqual([]);
    } finally {
      stop();
      load.mockRestore();
      pause.mockRestore();
    }
  });
});

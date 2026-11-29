import type { WebcamItem } from '../data/use-cameras.svelte.ts';
import { cameraKey } from '../data/camera-availability.svelte.ts';

const PROBE_TIMEOUT_MS = 8000;
const RETRY_FAILURE_MS = 10000;
const RETRY_SUCCESS_MS = 30000;

/** Checks the same browser-readable media types as the built-in camera player. */
export function isProbeableCamera(camera: WebcamItem): boolean {
  return camera.service !== 'iframe'
    && camera.service !== 'go2rtc'
    && !camera.service.startsWith('webrtc');
}

/** Probes every enabled stream while Fleet is mounted and reports failed cameras. */
export function startCameraProbes(
  cameras: readonly WebcamItem[],
  onFailures: (failed: readonly WebcamItem[]) => void,
): () => void {
  const failures = new Set<string>();
  const stops: Array<() => void> = [];
  let active = true;

  /** Publishes only changes so Fleet and Health do not redraw on healthy retries. */
  function update(camera: WebcamItem, failed: boolean): void {
    const key = cameraKey(camera);
    if (failed === failures.has(key)) return;
    if (failed) failures.add(key);
    else failures.delete(key);
    onFailures(cameras.filter((item) => failures.has(cameraKey(item))));
  }

  for (const camera of cameras) {
    if (!isProbeableCamera(camera)) continue;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let deadline: ReturnType<typeof setTimeout> | null = null;
    let media: HTMLImageElement | HTMLVideoElement | null = null;

    /** Releases each one-shot media request after its first frame or failure. */
    function release(): void {
      if (deadline) clearTimeout(deadline);
      deadline = null;
      if (!media) return;
      media.onerror = null;
      if (media instanceof HTMLImageElement) {
        media.onload = null;
        media.removeAttribute('src');
      } else {
        media.onloadeddata = null;
        media.pause();
        media.removeAttribute('src');
      }
      media = null;
    }

    /** Schedules recovery checks without keeping a failed stream open. */
    function finish(failed: boolean): void {
      if (!active || !media) return;
      release();
      update(camera, failed);
      retry = setTimeout(run, failed ? RETRY_FAILURE_MS : RETRY_SUCCESS_MS);
    }

    /** A missing first frame is a failure even if the browser emits no error. */
    function run(): void {
      if (!active) return;
      const url = camera.service === 'mjpegstreamer-adaptive' ? camera.snapshot_url : camera.stream_url;
      if (!url) {
        update(camera, true);
        retry = setTimeout(run, RETRY_FAILURE_MS);
        return;
      }
      if (camera.service === 'hlsstream') {
        const video = document.createElement('video');
        media = video;
        video.preload = 'auto';
        video.muted = true;
        video.onloadeddata = () => finish(false);
        video.onerror = () => finish(true);
        video.src = url;
        video.load();
      } else {
        const image = new Image();
        media = image;
        image.onload = () => finish(false);
        image.onerror = () => finish(true);
        image.src = url;
      }
      deadline = setTimeout(() => finish(true), PROBE_TIMEOUT_MS);
    }

    run();
    stops.push(() => {
      if (retry) clearTimeout(retry);
      release();
    });
  }

  return () => {
    active = false;
    for (const stop of stops) stop();
  };
}

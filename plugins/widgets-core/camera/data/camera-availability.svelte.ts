import type { WebcamItem } from './use-cameras.svelte.ts';
import { cameraKey } from '../lib/camera-utils.ts';

// Fleet owns probe results only while its camera panels are mounted.
let failuresByPrinter = $state<Record<string, readonly WebcamItem[]>>({});

/** Returns the enabled cameras whose streams failed a Fleet probe for one printer. */
export function cameraFailuresFor(printerId: string): readonly WebcamItem[] {
  return failuresByPrinter[printerId] ?? [];
}

/** Replaces one printer's Fleet failures without waking consumers for identical results. */
export function setCameraFailures(printerId: string, cameras: readonly WebcamItem[]): void {
  const previous = cameraFailuresFor(printerId);
  if (previous.length === cameras.length && previous.every((item, i) => cameraKey(item) === cameraKey(cameras[i]!))) return;
  failuresByPrinter = { ...failuresByPrinter, [printerId]: [...cameras] };
}

/** Removes a printer's probe results when Fleet closes or its panel unmounts. */
export function clearCameraFailures(printerId: string): void {
  if (!(printerId in failuresByPrinter)) return;
  const next = { ...failuresByPrinter };
  delete next[printerId];
  failuresByPrinter = next;
}

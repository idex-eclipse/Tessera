import type { PluginApi } from '../../../../plugin-sdk/src/types.ts';
import type { WebcamItem } from './use-cameras.svelte.ts';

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

/** Gives a camera a stable identity across Moonraker list refreshes. */
export function cameraKey(camera: Pick<WebcamItem, 'uid' | 'name'>): string {
  return camera.uid ? `uid:${camera.uid}` : `name:${camera.name}`;
}

type Observer = symbol;
type WidgetReport = { key: string; failed: boolean };

// Dashboard widgets can be duplicated; track each renderer so one healthy copy
// cannot clear a failure still observed by another copy of the same camera.
const widgetReports = new Map<Observer, WidgetReport>();

/** Removes one widget's last observation when it switches cameras or unmounts. */
export function clearWidgetCameraObserver(observer: Observer): void {
  widgetReports.delete(observer);
}

/** Notifies once when a rendered camera first fails, then rearms after recovery. */
export function reportWidgetCameraStatus(
  api: PluginApi,
  printerId: string,
  camera: WebcamItem,
  observer: Observer,
  status: 'available' | 'unavailable',
): void {
  const key = `${printerId}:${cameraKey(camera)}`;
  const wasFailed = [...widgetReports.values()].some((report) => report.key === key && report.failed);
  widgetReports.set(observer, { key, failed: status === 'unavailable' });
  if (wasFailed || status !== 'unavailable') return;

  const printer = api.printers.find((item) => item.id === printerId)?.name ?? printerId;
  api.notifications.push({
    printerId,
    severity: 'error',
    label: api.i18n.t('widgets.camera.title'),
    text: api.i18n.t('widgets.camera.streamFailedNotification', { printer, camera: camera.name }),
  });
}

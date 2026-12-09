import type { PluginApi } from '../../plugin-sdk/src/types.ts';
import { cameraKey } from './camera/lib/camera-utils.ts';

/**
 * Publishes a printer-scoped filament loss detected by the persistent monitor.
 * @param api The Core Widgets API that owns the notification.
 * @param printerId The printer whose enabled sensor lost filament.
 * @param sensorName The configured sensor name shown to the user.
 * @returns Nothing.
 */
export function publishFilamentRunout(api: PluginApi, printerId: string, sensorName: string): void {
  const printer = api.printers.find((item) => item.id === printerId)?.name ?? printerId;
  api.notifications.push({
    printerId,
    severity: 'critical',
    label: api.i18n.t('widgets.filament.title'),
    text: api.i18n.t('fleet.filament.runout', { printer, sensor: sensorName }),
  });
}

// Dashboard widgets can be duplicated; each renderer owns an independent observation.
const widgetCameraReports = new Map<symbol, { key: string; failed: boolean }>();

/**
 * Removes a camera widget's last observation when it switches streams or unmounts.
 * @param observer The renderer's stable token.
 * @returns Nothing.
 */
export function clearWidgetCameraObserver(observer: symbol): void {
  widgetCameraReports.delete(observer);
}

/**
 * Notifies once per camera failure episode across duplicate dashboard widgets.
 * @param api The Core Widgets API that owns the notification.
 * @param printerId The printer whose camera was checked.
 * @param camera The webcam identity and name shown to the user.
 * @param observer The renderer reporting this status.
 * @param status Whether its built-in stream is available.
 * @returns Nothing.
 */
export function reportWidgetCameraStatus(
  api: PluginApi,
  printerId: string,
  camera: { uid: string; name: string },
  observer: symbol,
  status: 'available' | 'unavailable',
): void {
  const key = `${printerId}:${cameraKey(camera)}`;
  const wasFailed = [...widgetCameraReports.values()].some((report) => report.key === key && report.failed);
  widgetCameraReports.set(observer, { key, failed: status === 'unavailable' });
  if (wasFailed || status !== 'unavailable') return;

  const printer = api.printers.find((item) => item.id === printerId)?.name ?? printerId;
  api.notifications.push({
    printerId,
    severity: 'error',
    label: api.i18n.t('widgets.camera.title'),
    text: api.i18n.t('widgets.camera.streamFailedNotification', { printer, camera: camera.name }),
  });
}

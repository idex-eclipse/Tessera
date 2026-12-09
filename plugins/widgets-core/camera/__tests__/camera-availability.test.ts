import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../../plugin-sdk/src/types.ts';
import type { WebcamItem } from '../data/use-cameras.svelte.ts';
import {
  cameraFailuresFor,
  clearCameraFailures,
  setCameraFailures,
} from '../data/camera-availability.svelte.ts';
import { clearWidgetCameraObserver, reportWidgetCameraStatus } from '../../notifications.ts';

const camera = { uid: 'cam-1', name: 'Front', enabled: true } as WebcamItem;
const other = { uid: 'cam-2', name: 'Rear', enabled: true } as WebcamItem;

/** Gives the notifier only the SDK methods it uses. */
function apiFixture() {
  const push = vi.fn();
  const api = {
    printers: [{ id: 'printer-1', name: 'Printer One' }],
    i18n: { t: (key: string, values?: Record<string, string>) => `${key}:${JSON.stringify(values ?? {})}` },
    notifications: { push },
  } as unknown as PluginApi;
  return { api, push };
}

afterEach(() => clearCameraFailures('printer-1'));

describe('camera Fleet failures', () => {
  it('keeps failures scoped to one printer and clears them at Fleet teardown', () => {
    setCameraFailures('printer-1', [camera, other]);
    expect(cameraFailuresFor('printer-1').map((item) => item.name)).toEqual(['Front', 'Rear']);
    expect(cameraFailuresFor('printer-2')).toEqual([]);
    clearCameraFailures('printer-1');
    expect(cameraFailuresFor('printer-1')).toEqual([]);
  });
});

describe('camera widget notifications', () => {
  it('sends one error for a failure episode and rearms after recovery', () => {
    const { api, push } = apiFixture();
    const observer = Symbol('widget');
    try {
      reportWidgetCameraStatus(api, 'printer-1', camera, observer, 'unavailable');
      reportWidgetCameraStatus(api, 'printer-1', camera, observer, 'unavailable');
      expect(push).toHaveBeenCalledTimes(1);
      expect(push).toHaveBeenCalledWith(expect.objectContaining({ printerId: 'printer-1', severity: 'error' }));
      reportWidgetCameraStatus(api, 'printer-1', camera, observer, 'available');
      reportWidgetCameraStatus(api, 'printer-1', camera, observer, 'unavailable');
      expect(push).toHaveBeenCalledTimes(2);
    } finally {
      clearWidgetCameraObserver(observer);
    }
  });

  it('does not duplicate failures from two widget instances', () => {
    const { api, push } = apiFixture();
    const first = Symbol('first');
    const second = Symbol('second');
    try {
      reportWidgetCameraStatus(api, 'printer-1', camera, first, 'unavailable');
      reportWidgetCameraStatus(api, 'printer-1', camera, second, 'unavailable');
      reportWidgetCameraStatus(api, 'printer-1', camera, first, 'available');
      reportWidgetCameraStatus(api, 'printer-1', camera, first, 'unavailable');
      expect(push).toHaveBeenCalledTimes(1);
      reportWidgetCameraStatus(api, 'printer-1', camera, second, 'available');
      reportWidgetCameraStatus(api, 'printer-1', camera, first, 'available');
      reportWidgetCameraStatus(api, 'printer-1', camera, first, 'unavailable');
      expect(push).toHaveBeenCalledTimes(2);
    } finally {
      clearWidgetCameraObserver(first);
      clearWidgetCameraObserver(second);
    }
  });
});

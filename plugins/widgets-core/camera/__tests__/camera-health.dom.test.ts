import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { WebcamItem } from '../data/use-cameras.svelte.ts';
import { clearCameraFailures, setCameraFailures } from '../data/camera-availability.svelte.ts';
import CameraHealthSection from '../components/fleet/CameraHealthSection.svelte';

vi.mock('../../../../plugin-sdk/src/svelte/index', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

afterEach(() => clearCameraFailures('target'));

describe('camera Fleet Health contribution', () => {
  it('reports warning count and renders only the target printer failures', async () => {
    const camera = { uid: 'front', name: 'Front' } as WebcamItem;
    setCameraFailures('target', [camera]);
    setCameraFailures('other', [{ uid: 'other', name: 'Other' } as WebcamItem]);
    const target = document.createElement('div');
    const reports: Array<{ severity: string; count: number }> = [];
    target.addEventListener('mpu:fleet-health-report', (event) => {
      reports.push((event as CustomEvent<{ severity: string; count: number }>).detail);
    });
    document.body.append(target);
    const component = mount(CameraHealthSection, { target, props: { mpuParams: { printerId: 'target' } } });
    try {
      await Promise.resolve();
      flushSync();
      expect(target.textContent).toContain('Front');
      expect(target.textContent).not.toContain('Other');
      expect(reports.at(-1)).toEqual({ severity: 'warn', count: 1 });
      clearCameraFailures('target');
      flushSync();
      expect(reports.at(-1)).toEqual({ severity: 'none', count: 0 });
    } finally {
      unmount(component);
      target.remove();
      clearCameraFailures('other');
    }
  });
});

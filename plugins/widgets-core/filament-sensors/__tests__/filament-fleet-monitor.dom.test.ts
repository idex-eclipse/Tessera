import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../../plugin-sdk/src/types.ts';
import { createFleetIndex } from '../../../../host/src/core/fleet-index.svelte.ts';
import FilamentPrinterMonitor from '../components/overlays/FilamentPrinterMonitor.svelte';

const fixture = vi.hoisted(() => ({
  sensors: {
    a: { id: 'filament_switch_sensor first', kind: 'switch', name: 'first' },
    b: { id: 'filament_motion_sensor second', kind: 'motion', name: 'second' },
  },
}));

vi.mock('../../../shared/klippy-state/use-klippy-state.svelte.ts', () => ({
  useKlippyState: () => ({ ready: true }),
}));

vi.mock('../data/use-filament.svelte.ts', () => ({
  useFilament: (_api: unknown, printerId: 'a' | 'b') => ({
    sensors: [fixture.sensors[printerId]],
    states: {
      [fixture.sensors[printerId].id]: {
        enabled: printerId !== 'a', detected: false, isActive: false,
        flowComp: false, diameter: null, raw: null,
      },
    },
  }),
}));

describe('persistent filament Fleet publication', () => {
  it('publishes each printer independently and removes only its own record on unmount', async () => {
    const index = createFleetIndex();
    const api = {
      moonrakerFor: () => ({ subscribe: () => () => {} }),
      fleet: {
        publish: (printerId: string, entry: Parameters<PluginApi['fleet']['publish']>[1]) =>
          index.publish('@core/widgets', printerId, entry),
        retract: (printerId: string) => index.retract('@core/widgets', printerId),
      },
    } as unknown as PluginApi;
    const target = document.createElement('div');
    document.body.append(target);
    const first = mount(FilamentPrinterMonitor, { target, props: { api, printerId: 'a' } });
    const second = mount(FilamentPrinterMonitor, { target, props: { api, printerId: 'b' } });
    try {
      await Promise.resolve();
      flushSync();
      expect(index.forPrinter('a')?.tags.map((tag) => tag.id)).toEqual(['filament-sensor-disabled']);
      expect(index.forPrinter('b')?.tags.map((tag) => tag.id)).toEqual(['filament-not-detected']);
      unmount(first);
      expect(index.forPrinter('a')).toBeNull();
      expect(index.forPrinter('b')?.tags.map((tag) => tag.id)).toEqual(['filament-not-detected']);
    } finally {
      unmount(second);
      target.remove();
    }
    expect(index.forPrinter('b')).toBeNull();
  });
});

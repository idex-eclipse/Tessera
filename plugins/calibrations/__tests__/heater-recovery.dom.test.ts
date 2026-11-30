import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../plugin-sdk/src/types';
import HeaterRecoveryProbe from './HeaterRecoveryProbe.svelte';

function createMockApi(overrides: {
  request: (method: string) => Promise<unknown>;
  subscribe: (
    objects: Record<string, string[]>,
    callback: (delta: unknown) => void,
    options?: { immediate?: boolean },
  ) => () => void;
  onNotify?: (event: string, callback: (params: unknown) => void) => () => void;
}): PluginApi {
  return {
    moonrakerFor: () => ({
      readyState: 'open',
      request: overrides.request,
      subscribe: overrides.subscribe,
      onReady: () => () => {},
      onNotify: overrides.onNotify ?? (() => () => {}),
      onConnectionStatusChange: () => () => {},
    }),
    onPrintersChange: () => () => {},
    onThemeChange: () => () => {},
  } as unknown as PluginApi;
}

function mountProbe(api: PluginApi, printerId: string) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(HeaterRecoveryProbe, { target, props: { api, printerId } });
  return {
    target,
    dispose: () => {
      unmount(component);
      target.remove();
    },
  };
}

/** An empty history after startup must still produce a live heater subscription. */
describe('heater chart recovery after Klipper startup', () => {
  it('keeps a live immediate subscription when temperature history is empty', async () => {
    const subscribe = vi.fn(
      (
        _objects: Record<string, string[]>,
        callback: (delta: unknown) => void,
        _options?: { immediate?: boolean },
      ) => {
        callback({ extruder: { temperature: 24 } });
        return () => {};
      },
    );
    const request = vi.fn(async (method: string) => {
      if (method === 'server.temperature_store') return {};
      throw new Error(`Unexpected request: ${method}`);
    });
    const api = createMockApi({ request, subscribe });
    const probe = mountProbe(api, 'heater-recovery-empty-history');

    try {
      await vi.waitFor(() => {
        flushSync();
        expect(subscribe).toHaveBeenCalledWith(
          { extruder: ['temperature', 'target', 'power'] },
          expect.any(Function),
          { immediate: true },
        );
        expect(probe.target.textContent).toBe('24');
      });
    } finally {
      probe.dispose();
    }
  });

  it('re-runs reseed when Klipper becomes ready after an empty history', async () => {
    // History is empty at startup; once Klipper reports ready, the store has data.
    let storeResponse: unknown = {};
    const request = vi.fn(async (method: string) => {
      if (method === 'server.temperature_store') return storeResponse;
      throw new Error(`Unexpected request: ${method}`);
    });
    const subscribe = vi.fn(
      (
        _objects: Record<string, string[]>,
        _callback: (delta: unknown) => void,
        _options?: { immediate?: boolean },
      ) => () => {},
    );
    const notifyListeners = new Map<string, (params: unknown) => void>();
    const onNotify = vi.fn((event: string, callback: (params: unknown) => void) => {
      notifyListeners.set(event, callback);
      return () => {
        notifyListeners.delete(event);
      };
    });
    const api = createMockApi({ request, subscribe, onNotify });
    const probe = mountProbe(api, 'heater-recovery-klippy-ready');

    try {
      // The first reseed raced Klipper startup and saw an empty store.
      await vi.waitFor(() => {
        expect(request).toHaveBeenCalledWith('server.temperature_store');
      });
      expect(probe.target.textContent).toBe('missing');

      storeResponse = {
        extruder: {
          temperatures: [20, 21],
          targets: [0, 0],
          powers: [0, 0],
          start_time: 1000,
        },
      };
      notifyListeners.get('notify_klippy_ready')?.({});

      await vi.waitFor(() => {
        flushSync();
        expect(request.mock.calls.filter(([m]) => m === 'server.temperature_store').length).toBeGreaterThanOrEqual(2);
        expect(probe.target.textContent).toBe('21');
      });
    } finally {
      probe.dispose();
    }
  });
});

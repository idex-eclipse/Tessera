import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../../plugin-sdk/src/types.ts';
import { createFleetIndex } from '../../../../host/src/core/fleet-index.svelte.ts';
import JobQueueFleetPanel from '../components/fleet/JobQueueFleetPanel.svelte';

// The panel receives its API as a prop, so the SDK context is intentionally absent.
vi.mock('../../../../plugin-sdk/src/svelte/index', () => ({
  useWidget: () => null,
  useI18n: () => ({ locale: 'en', t: (key: string) => key }),
}));

describe('Jobs Queue Fleet publication', () => {
  it('tracks notifications, connection freshness, and independent Core Widgets tags', async () => {
    const index = createFleetIndex();
    const printerId = 'queue-fleet-publication';
    const filament = Symbol('filament');
    let onReady: (() => void) | undefined;
    let onConnection: ((status: 'connecting' | 'open' | 'closed') => void) | undefined;
    let onQueue: ((payload: unknown) => void) | undefined;
    let status = {
      queued_jobs: [{ job_id: 'one', filename: 'one.gcode' }],
      queue_state: 'ready',
    };
    let pendingStatus: Promise<typeof status> | null = null;
    const request = vi.fn(async () => pendingStatus ? await pendingStatus : status);

    const api = {
      printer: { id: printerId, name: 'Queue printer' },
      printers: [{ id: printerId, name: 'Queue printer' }],
      i18n: { locale: 'en', t: (key: string) => key },
      fleet: {
        publish: (id: string, entry: Parameters<PluginApi['fleet']['publish']>[1]) =>
          index.publish('@core/widgets', id, entry),
        retract: (id: string) => index.retract('@core/widgets', id),
      },
      onPrintersChange: () => () => {},
      moonrakerFor: () => ({
        readyState: 'open',
        request,
        onReady: (callback: () => void) => {
          onReady = callback;
          queueMicrotask(callback);
          return () => { onReady = undefined; };
        },
        onConnectionStatusChange: (callback: typeof onConnection) => {
          onConnection = callback;
          return () => { onConnection = undefined; };
        },
        onNotify: (_event: string, callback: typeof onQueue) => {
          onQueue = callback;
          return () => { onQueue = undefined; };
        },
      }),
    } as unknown as PluginApi;

    // A second feature shares the same plugin record and must survive queue changes.
    const { setFleetContribution } = await import('../../fleet-contributions.ts');
    setFleetContribution(api.fleet, printerId, filament, {
      tags: [{ id: 'filament-not-detected', labelKey: 'fleet.filament.notDetected' }],
      searchText: '',
    });

    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(JobQueueFleetPanel, {
      target,
      props: { mpuApi: api, mpuParams: { printerId } },
    });
    flushSync();
    const tags = () => index.forPrinter(printerId)?.tags.map((tag) => tag.id);
    try {
      expect(onReady).toBeTypeOf('function');
      await vi.waitFor(() => {
        flushSync();
        expect(tags()).toEqual(['filament-not-detected', 'job-queue-nonempty']);
      });
      expect(request).toHaveBeenCalledTimes(1);

      onQueue?.([{ updated_queue: [1, 2, 3, 4].map((n) => ({ job_id: `${n}` })), queue_state: 'paused' }]);
      flushSync();
      expect(tags()).toEqual([
        'filament-not-detected', 'job-queue-nonempty', 'job-queue-over-three', 'job-queue-paused',
      ]);

      // A response from the old socket must not republish tags after disconnection.
      let resolveStale: ((value: typeof status) => void) | undefined;
      pendingStatus = new Promise((resolve) => { resolveStale = resolve; });
      onReady?.();
      onConnection?.('closed');
      resolveStale?.(status);
      pendingStatus = null;
      // The next task runs after the old request and its refresh continuation settle.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      flushSync();
      expect(tags()).toEqual(['filament-not-detected']);

      status = { queued_jobs: [], queue_state: 'paused' };
      onReady?.();
      await vi.waitFor(() => {
        flushSync();
        expect(tags()).toEqual(['filament-not-detected', 'job-queue-paused']);
      });
    } finally {
      unmount(component);
      expect(tags()).toEqual(['filament-not-detected']);
      setFleetContribution(api.fleet, printerId, filament, null);
      target.remove();
    }
  });
});

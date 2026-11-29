import { flushSync, mount, unmount, type Component } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import type { MoonrakerProxyHandle, PluginApi } from '../../../plugin-sdk/src/types';
import WithApi from '../../shared/file-table/__tests__/helpers/WithApi.svelte';
import HistoryFleetPanel from '../components/fleet/HistoryFleetPanel.svelte';

/** Captures connection transitions without opening a real Moonraker socket. */
type StatusListener = (status: 'open' | 'closed') => void;

/** Supplies paged history and controllable notifications for one fleet card. */
function fixture(initial: string[]) {
  let jobs = initial.map((status) => ({ status }));
  let onHistory: (() => void) | null = null;
  let onStatus: StatusListener | null = null;
  const request = vi.fn(async (_method: string, params: { limit: number; start: number }) => ({
    jobs: jobs.slice(params.start, params.start + params.limit),
  }));
  const handle = {
    request,
    readyState: 'open',
    onNotify: (_name: string, listener: () => void) => { onHistory = listener; return () => { onHistory = null; }; },
    onConnectionStatusChange: (listener: StatusListener) => { onStatus = listener; return () => { onStatus = null; }; },
  } as unknown as MoonrakerProxyHandle;
  const publish = vi.fn();
  const retract = vi.fn();
  const api = {
    printer: { id: 'active' },
    printers: [{ id: 'active', name: 'Active' }, { id: 'card', name: 'Card' }],
    moonrakerFor: vi.fn(() => handle),
    i18n: { t: (key: string) => key },
    fleet: { publish, retract },
  } as unknown as PluginApi;
  return {
    api, request, publish, retract,
    setJobs: (statuses: string[]) => { jobs = statuses.map((status) => ({ status })); },
    notify: () => onHistory?.(),
    status: (value: 'open' | 'closed') => onStatus?.(value),
  };
}

/** Flushes the small paged request chain and Svelte's effect queue. */
async function settle(): Promise<void> {
  for (let index = 0; index < 6; index++) await Promise.resolve();
  flushSync();
}

describe('History Fleet filters', () => {
  it('pages past active jobs and updates only the card printer after a history change', async () => {
    const f = fixture(['in_progress', 'paused', 'cancelled']);
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(WithApi, {
      target,
      props: { api: f.api, component: HistoryFleetPanel as unknown as Component<Record<string, unknown>>, props: { params: { printerId: 'card' } } },
    });
    try {
      await settle();
      expect(f.request).toHaveBeenCalledWith('server.history.list', { limit: 2, start: 2, order: 'desc' });
      expect(f.publish).toHaveBeenCalledWith('card', {
        tags: [expect.objectContaining({ id: 'history-last-failed' })], searchText: '',
      });
      expect(f.api.moonrakerFor).toHaveBeenCalledWith('card');

      f.setJobs(['completed']);
      f.notify();
      await settle();
      expect(f.publish).toHaveBeenLastCalledWith('card', {
        tags: [expect.objectContaining({ id: 'history-last-successful' })], searchText: '',
      });

      f.setJobs([]);
      f.notify();
      await settle();
      expect(f.retract).toHaveBeenCalledWith('card');
    } finally {
      unmount(component);
      expect(f.retract).toHaveBeenCalledWith('card');
      target.remove();
    }
  });

  it('withdraws a disconnected outcome and reloads it when the socket opens', async () => {
    const f = fixture(['completed']);
    const target = document.createElement('div');
    const component = mount(WithApi, {
      target,
      props: { api: f.api, component: HistoryFleetPanel as unknown as Component<Record<string, unknown>>, props: { params: { printerId: 'card' } } },
    });
    try {
      await settle();
      f.status('closed');
      expect(f.retract).toHaveBeenCalledWith('card');
      f.setJobs(['error']);
      f.status('open');
      await settle();
      expect(f.publish).toHaveBeenLastCalledWith('card', {
        tags: [expect.objectContaining({ id: 'history-last-failed' })], searchText: '',
      });
    } finally {
      unmount(component);
    }
  });

  it('ignores an older response after a newer history notification', async () => {
    const f = fixture(['error']);
    let release!: (value: { jobs: Array<{ status: string }> }) => void;
    f.request.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const target = document.createElement('div');
    const component = mount(WithApi, {
      target,
      props: { api: f.api, component: HistoryFleetPanel as unknown as Component<Record<string, unknown>>, props: { params: { printerId: 'card' } } },
    });
    try {
      await settle();
      f.setJobs(['completed']);
      f.notify();
      await settle();
      release({ jobs: [{ status: 'error' }] });
      await settle();
      expect(f.publish).toHaveBeenCalledTimes(1);
      expect(f.publish).toHaveBeenLastCalledWith('card', {
        tags: [expect.objectContaining({ id: 'history-last-successful' })], searchText: '',
      });
    } finally {
      unmount(component);
    }
  });

  it('removes the tag after a failed refresh and recovers on the next notification', async () => {
    const f = fixture(['completed']);
    const target = document.createElement('div');
    const component = mount(WithApi, {
      target,
      props: { api: f.api, component: HistoryFleetPanel as unknown as Component<Record<string, unknown>>, props: { params: { printerId: 'card' } } },
    });
    try {
      await settle();
      f.request.mockRejectedValueOnce(new Error('History unavailable'));
      f.notify();
      await settle();
      expect(f.retract).toHaveBeenCalledWith('card');
      f.setJobs(['cancelled']);
      f.notify();
      await settle();
      expect(f.publish).toHaveBeenLastCalledWith('card', {
        tags: [expect.objectContaining({ id: 'history-last-failed' })], searchText: '',
      });
    } finally {
      unmount(component);
    }
  });
});

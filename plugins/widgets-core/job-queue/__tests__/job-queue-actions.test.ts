import { describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, PluginApi } from '../../../../plugin-sdk/src/types';
import { executeJobQueueAction, setupJobQueueActions } from '../actions';
import { runJobQueueCommand } from '../data/use-job-queue.svelte';

/** A captured Action context must remain independent of the currently selected printer. */
function context(printerId: string, jobId?: string): ActionContext {
  return { printerId, pageId: null, viewId: 'queue-view', params: jobId ? { jobId } : {} };
}

/** Simulate one Moonraker queue while retaining the real per-printer store. */
function fixture(printerId: string) {
  const requests: Array<{ method: string; params: unknown }> = [];
  let notify: ((value: unknown) => void) | null = null;
  const jobs = [
    { job_id: 'first', filename: 'first.gcode', time_added: 0, time_in_queue: 0 },
    { job_id: 'second', filename: 'second.gcode', time_added: 0, time_in_queue: 0 },
  ];
  const status = { queued_jobs: jobs, queue_state: 'ready' };
  const request = vi.fn(async (method: string, params?: unknown) => {
    requests.push({ method, params });
    return status;
  });
  const handle = {
    request,
    onConnectionStatusChange: () => () => {},
    onReady: (callback: () => void) => { callback(); return () => {}; },
    onNotify: (_event: string, callback: (value: unknown) => void) => { notify = callback; return () => {}; },
  };
  const moonrakerFor = vi.fn((id: string) => {
    if (id !== printerId) throw new Error('Wrong printer');
    return handle;
  });
  const api = { printer: { id: 'active-other' }, moonrakerFor } as unknown as PluginApi;
  return {
    api, request, requests, moonrakerFor,
    publish() { notify?.([{ updated_queue: jobs, queue_state: 'ready' }]); },
  };
}

describe('Jobs Queue actions', () => {
  it('registers printer and view operations and disposes them', () => {
    const definitions = new Map<string, ActionDefinition>();
    const api = { actions: {
      register(action: ActionDefinition) {
        definitions.set(action.id, action);
        return () => { definitions.delete(action.id); };
      },
    } } as unknown as PluginApi;
    const off = setupJobQueueActions(api);
    expect(definitions.get('job-queue-clear')?.target).toBe('printer');
    expect(definitions.get('job-queue-remove')?.target).toBe('printer');
    expect(definitions.get('job-queue-fleet-close')?.target).toBe('view');
    expect(definitions.size).toBe(9);
    off();
    expect(definitions.size).toBe(0);
  });

  it('sends each queue command to the captured printer with stable job IDs', async () => {
    const target = fixture('queue-target-a');
    const signal = new AbortController().signal;
    await executeJobQueueAction(target.api, context('queue-target-a'), signal, 'start');
    target.publish();
    await executeJobQueueAction(target.api, context('queue-target-a'), signal, 'pause');
    await executeJobQueueAction(target.api, context('queue-target-a', 'second'), signal, 'jump');
    await executeJobQueueAction(target.api, context('queue-target-a', 'second'), signal, 'remove');
    await executeJobQueueAction(target.api, context('queue-target-a'), signal, 'clear');
    expect(target.requests.filter(call => call.method !== 'server.job_queue.status')).toEqual([
      { method: 'server.job_queue.start', params: undefined },
      { method: 'server.job_queue.pause', params: undefined },
      { method: 'server.job_queue.jump', params: { job_id: 'second' } },
      { method: 'server.job_queue.delete_job', params: { job_ids: ['second'] } },
      { method: 'server.job_queue.delete_job', params: { all: true } },
    ]);
    expect(target.moonrakerFor).toHaveBeenCalledWith('queue-target-a');
  });

  it('ignores stale rows and cancelled commands, and propagates command failures', async () => {
    const target = fixture('queue-target-b');
    const signal = new AbortController().signal;
    await runJobQueueCommand(target.api, 'queue-target-b', 'pause');
    target.publish();
    target.requests.length = 0;
    await executeJobQueueAction(target.api, context('queue-target-b', 'missing'), signal, 'remove');
    await executeJobQueueAction(target.api, context('queue-target-b', 'first'), signal, 'jump');
    const cancelled = new AbortController();
    cancelled.abort();
    await executeJobQueueAction(target.api, context('queue-target-b'), cancelled.signal, 'start');
    // The core rejects the missing row; row-position gating belongs to the mounted button.
    expect(target.requests).toEqual([{ method: 'server.job_queue.jump', params: { job_id: 'first' } }]);
    const failure = new Error('Moonraker rejected pause');
    target.request.mockRejectedValueOnce(failure);
    await expect(executeJobQueueAction(target.api, context('queue-target-b'), signal, 'pause')).rejects.toBe(failure);
  });
});

import { onDestroy } from 'svelte';

import type { PluginApi, MoonrakerProxyHandle } from '../../../../plugin-sdk/src/types';
import {
  createCoreKeeper,
  createDelegateStore,
} from '../../../shared/core-keeper/core-keeper';

export type QueueState = 'ready' | 'loading' | 'starting' | 'paused' | 'unknown';

export interface QueuedJob {
  job_id: string;
  filename: string;
  time_added: number;
  time_in_queue: number;
}

// ------------------------------------------------------------------
// Core factory: ядро СТАТИЧЕСКИ привязано к принтеру.
// Legacy-режим (без printerId) = делегат, следующий за активным принтером.
// Fleet-режим (с printerId) = прямое ядро с удержанием.
// ------------------------------------------------------------------
function createJobQueueCore(api: PluginApi, printerId: string) {
  let jobs = $state<QueuedJob[]>([]);
  let state = $state<QueueState>('unknown');
  let available = $state<boolean>(true);
  // Cached queue data is usable for Fleet only after a status read on this connection.
  let fresh = $state(false);

  let generation = 0;
  // A disconnect invalidates any status request still in flight.
  let statusRequest = 0;
  const unsubs: Array<() => void> = [];

  function safeHandle(): MoonrakerProxyHandle | null {
    try {
      return api.moonrakerFor(printerId);
    } catch {
      return null;
    }
  }

  async function req<T>(method: string, params?: unknown): Promise<T | null> {
    const h = safeHandle();
    if (!h) return null;
    try {
      return (await h.request<T>(method, params)) as T;
    } catch (e) {
      console.error(`[job-queue] ${method} failed:`, e);
      return null;
    }
  }

  function applyStatus(s: any): void {
    if (!s || typeof s !== 'object') return;

    const list = Array.isArray(s.queued_jobs)
      ? s.queued_jobs
      : Array.isArray(s.updated_queue)
        ? s.updated_queue
        : null;

    if (list) {
      jobs = (list as any[])
        .filter((j) => j && typeof j.job_id === 'string')
        .map((j) => ({
          job_id: j.job_id,
          filename: String(j.filename ?? ''),
          time_added: Number(j.time_added ?? 0),
          time_in_queue: Number(j.time_in_queue ?? 0),
        }));
    }

    if (typeof s.queue_state === 'string') {
      state = s.queue_state as QueueState;
    }
  }

  async function refresh(gen: number): Promise<void> {
    const request = ++statusRequest;
    const s = await req<any>('server.job_queue.status');
    if (gen !== generation || request !== statusRequest) return;
    if (s == null) {
      available = false;
      jobs = [];
      state = 'unknown';
      fresh = false;
    } else {
      available = true;
      applyStatus(s);
      // Fleet filters need a complete status before trusting cached queue data.
      fresh = typeof s.queue_state === 'string'
        && (Array.isArray(s.queued_jobs) || Array.isArray(s.updated_queue));
    }
  }

  // Actions

  async function remove(ids: string[]): Promise<void> {
    const s = await req<any>('server.job_queue.delete_job', { job_ids: ids });
    if (s) applyStatus(s);
  }

  async function clearAll(): Promise<void> {
    const s = await req<any>('server.job_queue.delete_job', { all: true });
    if (s) applyStatus(s);
  }

  async function pause(): Promise<void> {
    const s = await req<any>('server.job_queue.pause');
    if (s) applyStatus(s);
  }

  async function start(): Promise<void> {
    const s = await req<any>('server.job_queue.start');
    if (s) applyStatus(s);
  }

  async function jump(job_id: string): Promise<void> {
    const s = await req<any>('server.job_queue.jump', { job_id });
    if (s) applyStatus(s);
  }

  // Lifecycle

  function teardown(): void {
    generation++;
    statusRequest++;
    for (const u of unsubs.splice(0)) u();
  }

  function init(): void {
    const gen = ++generation;
    const h = safeHandle();
    if (!h) return;

    unsubs.push(
      h.onConnectionStatusChange((connection) => {
        if (gen !== generation || connection === 'open') return;
        // A reconnect must not expose tags derived from the previous socket session.
        statusRequest++;
        fresh = false;
      }),
      h.onReady(() => {
        if (gen === generation) void refresh(gen);
      }),
    );
    unsubs.push(
      h.onNotify('notify_job_queue_changed', (p: any) => {
        if (gen !== generation) return;
        // params: [{ action, updated_queue, queue_state }]
        const delta = Array.isArray(p) ? p[0] : p;
        applyStatus(delta);
      }),
    );
  }

  init();

  function destroy(): void {
    teardown();
  }

  return {
    get jobs() {
      return jobs;
    },
    get state() {
      return state;
    },
    get available() {
      return available;
    },
    get fresh() {
      return fresh;
    },
    remove,
    clearAll,
    pause,
    start,
    jump,
    destroy,
  };
}

export type JobQueueStore = ReturnType<typeof createJobQueueCore>;

// ------------------------------------------------------------------
// Keeper: ядра живут per-printer, переживают unmount (keep-alive).
// ------------------------------------------------------------------
const keeper = createCoreKeeper<JobQueueStore>({
  create: (pid, api) => createJobQueueCore(api, pid),
  cap: 4,
});

/**
 * Хук очереди заданий.
 *
 * Без printerId — legacy: делегирующий store, следующий за активным принтером;
 * refcount на текущего принтера, ядра других принтеров живут в keeper по
 * политике keep-alive. С printerId — fleet: прямое ядро с удержанием.
 */
export function useJobQueue(api: PluginApi, printerId?: string): JobQueueStore {
  if (printerId !== undefined) {
    const core = keeper.acquire(printerId, api);
    const offPrinters = api.onPrintersChange((printers) => {
      keeper.prune(printers.map((p) => p.id));
    });
    onDestroy(() => {
      offPrinters();
      keeper.release(printerId);
    });
    return core;
  }

  let heldPid = api.printer.id;
  keeper.acquire(heldPid, api);

  const offPrinter = api.onPrinterChange((p) => {
    keeper.release(heldPid);
    heldPid = p.id;
    keeper.acquire(heldPid, api);
  });

  const offPrinters = api.onPrintersChange((printers) => {
    keeper.prune(printers.map((p) => p.id));
  });

  onDestroy(() => {
    offPrinter();
    offPrinters();
    keeper.release(heldPid);
  });

  // Делегат: каждое чтение уходит в ядро ТЕКУЩЕГО активного принтера;
  // сигнал api.printer.id даёт реактивность смены вкладки.
  return createDelegateStore<JobQueueStore>(() => keeper.get(api.printer.id, api));
}

import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, ActionView, MpuParams, PluginApi } from '../../../../plugin-sdk/src/types';
import JobQueueFleetPanel from '../components/fleet/JobQueueFleetPanel.svelte';
import { setupJobQueueActions } from '../actions';

const state = vi.hoisted(() => ({
  available: true,
  queueState: 'ready',
  jobs: [{ job_id: 'job-1', filename: 'folder/part.gcode', time_added: 0, time_in_queue: 65 }],
  target: '',
  ready: true,
  pause: vi.fn(),
  start: vi.fn(),
  clearAll: vi.fn(),
  jump: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('../../../../plugin-sdk/src/svelte/index', () => ({
  useWidget: () => null,
  useI18n: () => ({ locale: 'en', t: (key: string) => key }),
}));
vi.mock('../data/use-job-queue.svelte.ts', () => ({
  runJobQueueCommand: async (_api: unknown, printerId: string, operation: string, jobId?: string) => {
    state.target = printerId;
    if (operation === 'pause') await state.pause();
    if (operation === 'start') await state.start();
    if (operation === 'clear') await state.clearAll();
    if (operation === 'jump') await state.jump(jobId);
    if (operation === 'remove') await state.remove([jobId]);
  },
  useJobQueue: (_api: unknown, printerId?: string) => {
    state.target = printerId ?? '';
    return {
      get available() { return state.available; },
      get state() { return state.queueState; },
      get jobs() { return state.jobs; },
      pause: state.pause,
      start: state.start,
      clearAll: state.clearAll,
      jump: state.jump,
      remove: state.remove,
    };
  },
}));
vi.mock('../../../shared/klippy-state/use-klippy-state.svelte.ts', () => ({
  useKlippyState: () => ({ get ready() { return state.ready; } }),
}));

function setup() {
  const definitions = new Map<string, ActionDefinition>();
  const listeners = new Set<() => void>();
  const context = (params: Readonly<MpuParams> = {}): ActionContext => ({
    printerId: 'target', pageId: null, viewId: 'queue-fleet', params,
  });
  const view: ActionView = {
    id: 'queue-fleet',
    state(id, params) { return { enabled: definitions.get(id)?.isEnabled?.(context(params)) === true, busy: false }; },
    async invoke(id, params) {
      const action = definitions.get(id);
      if (!action?.isEnabled?.(context(params))) return 'unavailable';
      try {
        await action.execute(context(params), new AbortController().signal);
        return 'done';
      } catch { return 'failed'; }
    },
  };
  const api = {
    printer: { id: 'active', name: 'Active' },
    printers: [{ id: 'active', name: 'Active' }, { id: 'target', name: 'Printer B' }],
    i18n: {
      locale: 'en',
      t: (key: string, params?: Record<string, string>) => key === 'widgets.jobQueue.fleetDialogTitle'
        ? `Job Queue — ${params?.name}` : key,
    },
    actions: {
      register(action: ActionDefinition) { definitions.set(action.id, action); return () => { definitions.delete(action.id); }; },
      view: () => view,
      invalidate: () => { for (const listener of listeners) listener(); },
      onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    },
  } as unknown as PluginApi;
  const offActions = setupJobQueueActions(api);
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(JobQueueFleetPanel, {
    target,
    props: { mpuApi: api, mpuParams: { printerId: 'target' } },
  });
  flushSync();
  const launcher = target.querySelector('button') as HTMLButtonElement;
  launcher.click();
  flushSync();
  return { target, stop: () => { unmount(component); offActions(); target.remove(); } };
}

afterEach(() => {
  state.available = true;
  state.queueState = 'ready';
  state.jobs = [{ job_id: 'job-1', filename: 'folder/part.gcode', time_added: 0, time_in_queue: 65 }];
  state.ready = true;
  vi.clearAllMocks();
});

describe('fleet Job Queue dialog', () => {
  it('uses the card printer and the same queue actions as the widget', async () => {
    const view = setup();
    try {
      expect(state.target).toBe('target');
      expect(view.target.querySelector('[role="dialog"]')?.textContent).toContain('Job Queue — Printer B');
      expect(view.target.textContent).toContain('part.gcode');
      const pause = [...view.target.querySelectorAll('button')]
        .find((button) => button.textContent?.includes('widgets.jobQueue.pause')) as HTMLButtonElement;
      pause.click();
      await vi.waitFor(() => expect(state.pause).toHaveBeenCalledTimes(1));
      const remove = view.target.querySelector('button.danger') as HTMLButtonElement;
      remove.click();
      await vi.waitFor(() => expect(state.remove).toHaveBeenCalledWith(['job-1']));
    } finally { view.stop(); }
  });

  it('preserves unavailable and empty states, including Klipper-not-ready start gating', () => {
    state.available = false;
    let view = setup();
    expect(view.target.textContent).toContain('widgets.jobQueue.unavailable');
    view.stop();

    state.available = true;
    state.jobs = [];
    state.queueState = 'paused';
    view = setup();
    expect(view.target.textContent).toContain('widgets.jobQueue.empty');
    view.stop();

    state.jobs = [{ job_id: 'job-1', filename: 'part.gcode', time_added: 0, time_in_queue: 0 }];
    state.ready = false;
    view = setup();
    const start = [...view.target.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('widgets.jobQueue.start')) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(start.title).toBe('common.klipperNotReady');
    view.stop();
  });

  it('keeps clear confirmation open after a failed command', async () => {
    state.clearAll.mockRejectedValueOnce(new Error('Moonraker rejected clear'));
    const view = setup();
    try {
      const clear = [...view.target.querySelectorAll('button')]
        .find(button => button.textContent?.includes('widgets.jobQueue.clear')) as HTMLButtonElement;
      clear.click();
      flushSync();
      const dialog = view.target.querySelector('[role="alertdialog"]') as HTMLElement;
      expect(dialog).toBeTruthy();
      (dialog.querySelector('.btn.danger') as HTMLButtonElement).click();
      await vi.waitFor(() => expect(state.clearAll).toHaveBeenCalledOnce());
      expect(view.target.querySelector('[role="alertdialog"]')).toBeTruthy();
      (dialog.querySelector('.btn-secondary') as HTMLButtonElement).click();
      flushSync();
      expect(view.target.querySelector('[role="alertdialog"]')).toBeNull();
    } finally { view.stop(); }
  });

  it('closes clear confirmation after Moonraker accepts the command', async () => {
    const view = setup();
    try {
      const clear = [...view.target.querySelectorAll('button')]
        .find(button => button.textContent?.includes('widgets.jobQueue.clear')) as HTMLButtonElement;
      clear.click();
      flushSync();
      const dialog = view.target.querySelector('[role="alertdialog"]') as HTMLElement;
      (dialog.querySelector('.btn.danger') as HTMLButtonElement).click();
      await vi.waitFor(() => expect(state.clearAll).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(view.target.querySelector('[role="alertdialog"]')).toBeNull());
      expect(state.target).toBe('target');
    } finally { view.stop(); }
  });
});

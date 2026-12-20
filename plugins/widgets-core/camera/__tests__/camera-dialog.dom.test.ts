import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, ActionView, MpuParams, PluginApi } from '../../../../plugin-sdk/src/types';
import { cameraActionBridge, setupCameraActions } from '../actions';
import CameraDialog from '../components/shared/CameraDialog.svelte';
import type { WebcamItem } from '../data/use-cameras.svelte';
import ConfirmDialog from '../../../shared/confirm-dialog.svelte';

const context = vi.hoisted(() => ({ api: null as PluginApi | null }));

vi.mock('../../../../plugin-sdk/src/svelte/index', () => ({
  useWidget: () => context.api,
  useI18n: () => ({ t: (key: string) => key }),
}));

/** Provide the same Action availability and dispatch calls that the mounted dialog uses. */
function makeApi(): PluginApi {
  const definitions = new Map<string, ActionDefinition>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const actionContext = (params: Readonly<MpuParams> = {}): ActionContext => ({
    printerId: 'printer-a', pageId: null, viewId: 'camera-view', params,
  });
  const view: ActionView = {
    id: 'camera-view',
    state(id, params) { return { enabled: definitions.get(id)?.isEnabled?.(actionContext(params)) === true, busy: false }; },
    async invoke(id, params) {
      const action = definitions.get(id);
      if (!action?.isEnabled?.(actionContext(params))) return 'unavailable';
      try { await action.execute(actionContext(params), new AbortController().signal); return 'done'; }
      catch { return 'failed'; }
    },
  };
  return { actions: {
    register(definition: ActionDefinition) { definitions.set(definition.id, definition); return () => { definitions.delete(definition.id); }; },
    view: () => view,
    invalidate: notify,
    onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  } } as unknown as PluginApi;
}

afterEach(() => { context.api = null; document.body.replaceChildren(); });

describe('Camera dialog actions', () => {
  it('keeps delete confirmation open when its printer action fails', async () => {
    context.api = makeApi();
    const off = setupCameraActions(context.api);
    const onConfirm = vi.fn(async () => { throw new Error('Moonraker unavailable'); });
    const onClose = vi.fn();
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(ConfirmDialog, { target, props: {
      open: true, title: 'Delete', message: 'Delete camera?', confirmLabel: 'Delete', danger: true,
      onConfirm, onClose, closeOnConfirm: false, actionBridge: cameraActionBridge(context.api),
    } });
    try {
      flushSync();
      target.querySelector<HTMLButtonElement>('button.danger')!.click();
      await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
      expect(onClose).not.toHaveBeenCalled();
      expect(target.querySelector('.dialog')).not.toBeNull();
    } finally {
      unmount(component);
      off();
      target.remove();
    }
  });

  it('commits discrete fields through Action and retains the draft after a failed save', async () => {
    context.api = makeApi();
    const off = setupCameraActions(context.api);
    const onSave = vi.fn(async (_item: WebcamItem, _isNew: boolean, _printerId?: string) => { throw new Error('Moonraker unavailable'); });
    const onClose = vi.fn();
    const target = document.createElement('div');
    document.body.append(target);
    const component = mount(CameraDialog, { target, props: { dialogState: { mode: 'add' }, onSave, onClose } });
    try {
      flushSync();
      const name = target.querySelector<HTMLInputElement>('input[type="text"]')!;
      const enabled = target.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      const save = target.querySelector<HTMLButtonElement>('button.primary')!;
      expect(save.disabled).toBe(true);
      name.value = 'Front';
      name.dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
      expect(save.disabled).toBe(false);
      enabled.click();
      const rotation = target.querySelector<HTMLSelectElement>('select')!;
      rotation.value = '90';
      rotation.dispatchEvent(new Event('change', { bubbles: true }));
      save.click();
      await vi.waitFor(() => expect(onSave).toHaveBeenCalledOnce());
      expect(onSave.mock.calls[0]?.[0]).toMatchObject({ name: 'Front', enabled: false, rotation: 90 });
      expect(onSave.mock.calls[0]?.[2]).toBe('printer-a');
      expect(target.querySelector('.dlg')).not.toBeNull();
      expect(name.value).toBe('Front');
      expect(onClose).not.toHaveBeenCalled();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    } finally {
      unmount(component);
      off();
      target.remove();
    }
  });
});

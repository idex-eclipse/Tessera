import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, ActionResult, ActionView, MpuParams, PluginApi } from '../../../../plugin-sdk/src/types';
import { cameraActionBridge, cameraControls, invokeCameraAction, setupCameraActions } from '../actions';

/** A small Action host keeps availability and busy behavior observable in DOM tests. */
function fixture() {
  const definitions = new Map<string, ActionDefinition>();
  const listeners = new Set<() => void>();
  const running = new Set<string>();
  let printerId = 'printer-a';
  const context = (params: Readonly<MpuParams> = {}): ActionContext => ({ printerId, pageId: null, viewId: 'camera-view', params });
  const notify = () => { for (const listener of listeners) listener(); };
  const view: ActionView = {
    id: 'camera-view',
    state(id, params) {
      const enabled = definitions.get(id)?.isEnabled?.(context(params)) === true && !running.has(id);
      return { enabled, busy: running.has(id) };
    },
    async invoke(id, params) {
      const action = definitions.get(id);
      if (!action?.isEnabled?.(context(params))) return 'unavailable';
      if (running.has(id)) return 'busy';
      const captured = context(params);
      running.add(id);
      notify();
      try { await action.execute(captured, new AbortController().signal); return 'done'; }
      finally { running.delete(id); notify(); }
    },
  };
  const api = { actions: {
    register(action: ActionDefinition) { definitions.set(action.id, action); return () => { definitions.delete(action.id); }; },
    view: () => view,
    invalidate: notify,
    onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  } } as unknown as PluginApi;
  return { api, definitions, setPrinter(id: string) { printerId = id; } };
}

afterEach(() => { document.body.replaceChildren(); });

describe('Camera actions', () => {
  it('registers stable camera commands and revokes them with the plugin generation', () => {
    const host = fixture();
    const off = setupCameraActions(host.api);
    expect(host.definitions.has('camera-save')).toBe(true);
    expect(host.definitions.has('camera-fleet-select')).toBe(true);
    expect(host.definitions.get('camera-save')?.target).toBe('printer');
    expect(host.definitions.get('camera-fleet-select')?.target).toBe('view');
    off();
    expect(host.definitions.size).toBe(0);
  });

  it('disables a button while its action runs and keeps the originating printer', async () => {
    const host = fixture();
    const off = setupCameraActions(host.api);
    const button = document.createElement('button');
    document.body.append(button);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const seen: string[] = [];
    const action = cameraControls(host.api).button(button, {
      id: 'camera-save', run: async context => { seen.push(context.printerId ?? ''); await pending; },
    });
    expect(button.disabled).toBe(false);
    button.click();
    expect(button.disabled).toBe(true);
    host.setPrinter('printer-b');
    finish();
    await pending;
    expect(seen).toEqual(['printer-a']);
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    action.destroy();
    off();
  });

  it('routes a discrete field change and shared confirmation through registered actions', async () => {
    const host = fixture();
    const off = setupCameraActions(host.api);
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    document.body.append(checkbox);
    let checked = false;
    const action = cameraControls(host.api).change(checkbox, {
      id: 'camera-update-setting', run: context => { checked = context.params.value === 'true'; },
    });
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
    expect(checked).toBe(true);
    const confirm = vi.fn();
    await cameraActionBridge(host.api).invoke(checkbox, 'dialog-confirm', confirm);
    expect(confirm).toHaveBeenCalledOnce();
    action.destroy();
    off();
  });

  it('rejects a stale view control after it is detached', async () => {
    const host = fixture();
    const off = setupCameraActions(host.api);
    const button = document.createElement('button');
    document.body.append(button);
    const run = vi.fn();
    const action = cameraControls(host.api).button(button, { id: 'camera-open-add', run });
    action.destroy();
    const result: ActionResult = await invokeCameraAction(host.api, null, 'camera-open-add', run);
    expect(result).toBe('unavailable');
    expect(run).not.toHaveBeenCalled();
    off();
  });
});

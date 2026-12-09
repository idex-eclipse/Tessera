import { afterEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import type { ActionContext, PluginApi, PluginManifest } from '../../../../plugin-sdk/src/types';
import { createActionRegistry, mountActionSurface } from '../action-registry.svelte';
import { createGuardAgent } from '../guard-agent';
import { createHotkeyManager } from '../hotkey-manager.svelte';
import { actionComboPolicy } from '../hotkeys';
import { createPluginLoader } from '../plugin-loader.svelte';
import { createPluginRegistry } from '../plugin-registry.svelte';
import { createSettingsStore } from '../settings-store.svelte';
import { MemoryStorage } from '../storage';

const url = 'http://localhost/plugins/sample/manifest.json';
const manifest: PluginManifest = {
  id: 'example/sample', name: 'Sample', entry: 'index.js', version: '1.0.0', pluginApi: '1.3',
  pages: [{ id: 'sample', titleKey: 'sample.title', element: 'example-page' }],
  actions: [{ id: 'refresh', titleKey: 'sample.refresh', target: 'printer', handler: 'run', isEnabled: 'enabled' }],
  setupActions: 'setup',
  hotkeys: [{ id: 'reload', action: 'refresh', scope: 'plugin' }],
};

/** Exercises remote install, reload, keyboard dispatch and per-surface invocation together. */
async function fixture() {
  const settings = createSettingsStore({ storage: new MemoryStorage() });
  const registry = createPluginRegistry(settings);
  let printer = 'A';
  let enabled = true;
  const run = vi.fn(async (_api: PluginApi, _ctx: ActionContext, _signal: AbortSignal) => {});
  const cleanup = vi.fn();
  const setup = vi.fn((_api: PluginApi) => cleanup);
  const fetchManifest = vi.fn(async () => structuredClone(manifest));
  const loader = createPluginLoader({ registry, settings, guardAgent: createGuardAgent(), fetchManifest,
    importModule: async () => ({ run, enabled: () => enabled, setup }) });
  const errors = vi.fn();
  const actions = createActionRegistry({
    activePrinter: () => printer, page: () => 'sample', applies: () => true, report: errors,
    createApi: (m, facade) => ({ pluginId: m.id, actions: facade }) as PluginApi,
  });
  loader.connectActions(actions);
  await loader.installRemotePlugin(url);
  const api = actions.apiFor(manifest.id)!;
  const button = document.createElement('button');
  document.body.append(button);
  const unmount = mountActionSurface(api, button, () => 'A');
  const view = api.actions.view(button);
  const keys = createHotkeyManager({
    registry, actions, getOverrides: () => settings.ui.hotkeyOverrides, getModule: loader.getModule,
    getRoute: () => ({ kind: 'plugin-page', pageId: 'sample', printerId: printer, query: {} }),
    getApi: () => api, appliesToActivePrinter: () => true,
  });
  return { api, actions, loader, fetchManifest, run, errors, cleanup, setup, settings, keys, view, button, unmount,
    switchPrinter() { printer = 'B'; }, disable() { enabled = false; } };
}

afterEach(() => { document.body.replaceChildren(); });

describe('plugin-owned actions', () => {
  it('shares one operation between a button and reassigned physical key and leaves rejected input alone', async () => {
    const f = await fixture();
    const stop = f.keys.start();
    try {
      f.button.onclick = () => { void f.view.invoke('refresh'); };
      f.button.click();
      await tick();
      f.settings.setHotkeyOverride('example/sample:reload', 'Alt+R');
      const press = (el: HTMLElement, options: KeyboardEventInit = {}) => {
        const e = new KeyboardEvent('keydown', { bubbles: true, composed: true, cancelable: true,
          code: 'KeyR', key: 'к', altKey: true, ...options });
        el.dispatchEvent(e);
        return e.defaultPrevented;
      };
      expect(press(f.button)).toBe(true);
      await tick();
      expect(f.run.mock.calls.map(call => call[1].printerId)).toEqual(['A', 'A']);
      const input = document.createElement('input');
      f.button.after(input);
      expect(press(input)).toBe(false);
      expect(press(f.button, { isComposing: true })).toBe(false);
      expect(press(f.button, { repeat: true })).toBe(false);
      f.disable();
      expect(press(f.button)).toBe(false);
      expect(await f.view.invoke('refresh')).toBe('unavailable');
      expect(f.run).toHaveBeenCalledTimes(2);
    } finally { stop(); }
  });

  it('copies item parameters, pins printer A across an await and releases busy after failure', async () => {
    const f = await fixture();
    let finish!: () => void;
    const targets: string[] = [];
    f.run.mockImplementation(async (_api, ctx) => {
      await new Promise<void>(resolve => { finish = resolve; });
      targets.push(ctx.printerId!, ctx.params.item!);
      throw new Error('read failed');
    });
    const params = { item: 'old' };
    const first = f.view.invoke('refresh', params);
    f.switchPrinter();
    params.item = 'new';
    expect(f.view.state('refresh')).toEqual({ enabled: false, busy: true });
    expect(await f.view.invoke('refresh')).toBe('busy');
    finish();
    expect(await first).toBe('failed');
    expect(targets).toEqual(['A', 'old']);
    expect(f.errors).toHaveBeenCalledTimes(1);
    expect(f.view.state('refresh').enabled).toBe(true);
  });

  it('revokes a pending view action on unmount and isolates stale disposers', async () => {
    const f = await fixture();
    const def = { id: 'edit', target: 'view' as const, titleKey: 'sample.edit',
      execute: (_ctx: ActionContext, signal: AbortSignal) => new Promise<void>(resolve =>
        signal.addEventListener('abort', () => resolve(), { once: true })) };
    const off = f.api.actions.register(def, [{ id: 'edit', scope: 'plugin', action: 'edit', keys: 'F2' }]);
    expect(() => f.api.actions.register(def)).toThrow();
    const run = f.view.invoke('edit');
    f.unmount();
    expect(await run).toBe('cancelled');
    expect(await f.view.invoke('edit')).toBe('unavailable');
    off();
    f.api.actions.register(def);
    off();
    expect(f.actions.has(manifest.id, 'edit')).toBe(true);
  });

  it('keeps nested surfaces on their originating printer and rejects stale or foreign selections', async () => {
    const f = await fixture();
    const child = document.createElement('span');
    f.button.append(child);
    f.switchPrinter();
    const release = mountActionSurface(f.api, child);
    const nested = f.api.actions.view(child);
    expect(await nested.invoke('refresh')).toBe('done');
    expect(f.run.mock.calls[0]![1].printerId).toBe('A');
    child.hidden = true;
    expect(await nested.invoke('refresh')).toBe('unavailable');
    child.hidden = false;
    expect(await nested.invoke('refresh', { item: [] } as unknown as Record<string, string>)).toBe('unavailable');
    expect(await nested.invoke('missing')).toBe('unavailable');
    release();
    const foreign = mountActionSurface({} as PluginApi, child, () => 'B');
    expect(() => f.api.actions.view(child)).toThrow();
    expect(await nested.invoke('refresh')).toBe('unavailable');
    foreign();
    expect(f.run).toHaveBeenCalledTimes(1);
  });

  it('retains a disable requested while the new module downloads', async () => {
    const f = await fixture();
    let finish!: (value: PluginManifest) => void;
    f.fetchManifest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = f.loader.reloadRemotePlugin(url);
    f.loader.setPluginEnabled(url, false);
    finish(structuredClone(manifest));
    await pending;
    expect(f.actions.has(manifest.id, 'refresh')).toBe(false);
    expect(f.keys.items).toEqual([]);
    expect(f.setup).toHaveBeenCalledTimes(1);
  });

  it('targets the focused fleet printer without exposing another plugin’s view', async () => {
    const f = await fixture();
    const other = document.createElement('button');
    document.body.append(other);
    const unmount = mountActionSurface({} as PluginApi, other, () => 'fleet-B');
    const stop = f.keys.start();
    try {
      f.settings.setHotkeyOverride('example/sample:reload', 'Alt+R');
      other.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'KeyR', key: 'r', altKey: true }));
      expect(f.run.mock.calls[0]![1]).toMatchObject({ printerId: 'fleet-B', viewId: null });
    } finally { stop(); unmount(); }
  });

  it('preserves an active registration when Settings reconciles the installed plugin list', async () => {
    const f = await fixture();
    await f.loader.loadEnabledPlugins();
    expect(f.actions.apiFor(manifest.id)).toBe(f.api);
    expect(f.setup).toHaveBeenCalledTimes(1);
    f.settings.setPluginEnabled(url, false);
    await f.loader.loadEnabledPlugins();
    expect(await f.view.invoke('refresh')).toBe('unavailable');
    f.settings.setPluginEnabled(url, true);
    await f.loader.loadEnabledPlugins();
    expect(f.setup).toHaveBeenCalledTimes(2);
    expect(f.actions.apiFor(manifest.id)).not.toBe(f.api);
  });

  it('keeps the previous generation on bad setup and revokes it on disable or successful reload', async () => {
    const f = await fixture();
    f.setup.mockImplementationOnce(() => { throw new Error('setup failed'); });
    await expect(f.loader.reloadRemotePlugin(url)).rejects.toThrow('setup failed');
    expect(await f.view.invoke('refresh')).toBe('done');
    f.loader.setPluginEnabled(url, false);
    expect(await f.view.invoke('refresh')).toBe('unavailable');
    expect(f.cleanup).toHaveBeenCalledTimes(1);
    expect(() => f.api.actions.register({ id: 'stale', titleKey: 'x', target: 'app', execute() {} })).toThrow();
    f.loader.setPluginEnabled(url, true);
    const generation = f.actions.apiFor(manifest.id);
    expect(generation).not.toBe(f.api);
    await f.loader.reloadRemotePlugin(url);
    expect(f.actions.apiFor(manifest.id)).not.toBe(generation);
    f.loader.uninstallRemotePlugin(url);
    expect(f.actions.bindings).toEqual([]);
  });

  it('refuses reserved and unknown new bindings and allows named physical keys', () => {
    for (const key of ['Mod+W', 'Ctrl+Tab', 'Alt+F4', 'Meta+Q', 'NoSuchKey']) expect(actionComboPolicy(key)).toBe('blocked');
    for (const key of ['F2', 'Ctrl+Shift+ArrowLeft', 'Alt+K', 'Mod+/', 'Space', 'Escape']) expect(actionComboPolicy(key)).toBe('ok');
    expect(actionComboPolicy('F12')).toBe('warning');
  });
});

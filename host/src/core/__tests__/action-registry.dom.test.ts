import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionContext, PluginApi, PluginManifest } from '../../../../plugin-sdk/src/types';
import { createActionRegistry, mountActionSurface } from '../action-registry.svelte';
import { createGuardAgent } from '../guard-agent';
import { createPluginLoader } from '../plugin-loader.svelte';
import { createPluginRegistry } from '../plugin-registry.svelte';
import { createSettingsStore } from '../settings-store.svelte';
import { MemoryStorage } from '../storage';

const url = 'http://localhost/plugins/sample/manifest.json';
const manifest: PluginManifest = {
  id: 'example/sample', name: 'Sample', entry: 'index.js', version: '1.0.0', pluginApi: '1.2',
  pages: [{ id: 'sample', titleKey: 'sample.title', element: 'example-page' }],
  actions: [{ id: 'refresh', titleKey: 'sample.refresh', target: 'printer', handler: 'run', isEnabled: 'enabled' }],
  setupActions: 'setup',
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
  return { api, actions, loader, fetchManifest, run, errors, cleanup, setup, settings, view, button, unmount,
    switchPrinter() { printer = 'B'; }, disable() { enabled = false; } };
}

afterEach(() => { document.body.replaceChildren(); });

describe('plugin-owned actions', () => {
  it('retains a disable requested while the new module downloads', async () => {
    const f = await fixture();
    let finish!: (value: PluginManifest) => void;
    f.fetchManifest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = f.loader.reloadRemotePlugin(url);
    f.loader.setPluginEnabled(url, false);
    finish(structuredClone(manifest));
    await pending;
    expect(f.actions.has(manifest.id, 'refresh')).toBe(false);
    expect(f.setup).toHaveBeenCalledTimes(1);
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
});

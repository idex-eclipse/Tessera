import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionContext, PluginApi } from '../../../plugin-sdk/src/types';
import { createActionRegistry, mountActionSurface } from '../../../host/src/core/action-registry.svelte';
import type { LoadedPlugin } from '../../../host/src/core/plugin-loader.svelte';
import { invokeConfigControl, openConfig, setupConfigActions } from '../actions';
import { configManifest } from '../manifest';

/** Use the host registry so tests cover real ownership, busy state and captured context. */
function fixture() {
  const errors = vi.fn();
  const registry = createActionRegistry({
    activePrinter: () => 'printer-a', page: () => 'config', applies: () => true,
    report: errors,
    createApi: (_manifest, actions) => ({
      pluginId: '@core/config', printer: { id: 'printer-a' }, actions,
    }) as PluginApi,
  });
  registry.prepare({ manifest: configManifest, module: { openConfig, setupConfigActions } } as LoadedPlugin)();
  const api = registry.apiFor(configManifest.id)!;
  const first = document.createElement('button');
  const second = document.createElement('button');
  document.body.append(first, second);
  const unmountFirst = mountActionSurface(api, first, () => 'printer-a');
  const unmountSecond = mountActionSurface(api, second, () => 'printer-b');
  return { api, registry, errors, first, second, unmountFirst, unmountSecond };
}

afterEach(() => { document.body.replaceChildren(); });

describe('Config action routing', () => {
  it('pins a file operation to the originating printer and preserves its parameters', async () => {
    const f = fixture();
    let finish!: () => void;
    const seen: ActionContext[] = [];
    const pending = invokeConfigControl(f.api, f.second, 'file-confirm-delete', async (ctx) => {
      seen.push(ctx!);
      await new Promise<void>(resolve => { finish = resolve; });
    }, { path: 'printer.cfg' }, 'printer');
    expect(f.registry.has(configManifest.id, 'file-confirm-delete')).toBe(true);
    expect(seen[0]).toMatchObject({ printerId: 'printer-b', params: { path: 'printer.cfg' } });
    const duplicate = vi.fn();
    await invokeConfigControl(f.api, f.second, 'file-confirm-delete', duplicate, { path: 'other.cfg' }, 'printer');
    expect(duplicate).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(f.errors).not.toHaveBeenCalled();
    f.unmountFirst(); f.unmountSecond();
  });

  it('uses the editor-save action for its button as well as its hotkey', async () => {
    const f = fixture();
    const save = vi.fn();
    await invokeConfigControl(f.api, f.first, 'editor-save', save);
    expect(save).toHaveBeenCalledTimes(1);
    expect(f.registry.has(configManifest.id, 'editor-save')).toBe(true);
    f.unmountFirst(); f.unmountSecond();
  });

  it('cancels a view command when its surface unmounts', async () => {
    const f = fixture();
    let finish!: () => void;
    const signals: AbortSignal[] = [];
    const pending = invokeConfigControl(f.api, f.first, 'image-fit', async (_ctx, actionSignal) => {
      if (actionSignal) signals.push(actionSignal);
      await new Promise<void>(resolve => { finish = resolve; });
    });
    f.unmountFirst();
    expect(signals[0]?.aborted).toBe(true);
    finish();
    await pending;
    f.unmountSecond();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionContext, PluginApi } from '../../../plugin-sdk/src/types';
import { createActionRegistry, mountActionSurface } from '../../../host/src/core/action-registry.svelte';
import type { LoadedPlugin } from '../../../host/src/core/plugin-loader.svelte';
import { openPreview, previewControls, setupPreviewActions } from '../actions';
import { gcodePreviewManifest } from '../manifest';

/** Mounts two real action surfaces to exercise the host's view and printer dispatch. */
function fixture() {
  const errors = vi.fn();
  const registry = createActionRegistry({
    activePrinter: () => 'printer-a', page: () => 'gcode-preview', applies: () => true,
    report: errors,
    createApi: (_manifest, actions) => ({
      printer: { id: 'printer-a' }, actions,
      moonrakerFor: (id: string) => ({ request: vi.fn(async () => id) }),
    }) as unknown as PluginApi,
  });
  registry.prepare({ manifest: gcodePreviewManifest, module: { openPreview, setupPreviewActions } } as LoadedPlugin)();
  const api = registry.apiFor(gcodePreviewManifest.id)!;
  const page = document.createElement('button');
  const widget = document.createElement('button');
  document.body.append(page, widget);
  const unmountPage = mountActionSurface(api, page, () => 'printer-a');
  const unmountWidget = mountActionSurface(api, widget, () => 'printer-a');
  return { api, registry, errors, page, widget, unmountPage, unmountWidget };
}

afterEach(() => { document.body.replaceChildren(); });

describe('preview action routing', () => {
  it('changes only the selected view and blocks a second invocation while busy', async () => {
    const f = fixture();
    const seen: string[] = [];
    let finish!: () => void;
    const controls = previewControls(f.api);
    const page = controls.bind(f.page, { controls: {
      'toggle-travel': { run: () => { seen.push('page'); } },
      'reload-preview': { run: () => new Promise<void>(resolve => { finish = resolve; }) },
    } });
    const widget = controls.bind(f.widget, { controls: {
      'toggle-travel': { run: () => { seen.push('widget'); } },
    } });
    try {
      expect(await f.api.actions.view(f.page).invoke('toggle-travel')).toBe('done');
      expect(seen).toEqual(['page']);
      const reload = f.api.actions.view(f.page).invoke('reload-preview');
      expect(f.api.actions.view(f.page).state('reload-preview')).toEqual({ enabled: false, busy: true });
      expect(await f.api.actions.view(f.page).invoke('reload-preview')).toBe('busy');
      finish();
      expect(await reload).toBe('done');
      expect(f.api.actions.view(f.widget).state('reload-preview').enabled).toBe(false);
    } finally { page.destroy(); widget.destroy(); f.unmountPage(); f.unmountWidget(); }
  });

  it('routes a focused shortcut to its view and leaves unavailable shortcuts alone', async () => {
    const f = fixture();
    let pageCount = 0;
    let widgetCount = 0;
    let dialogOpen = false;
    const controls = previewControls(f.api);
    const page = controls.bind(f.page, { dialogOpen: () => dialogOpen, controls: {
      'toggle-travel': { run: () => { pageCount++; } },
    } });
    const widget = controls.bind(f.widget, { controls: {
      'toggle-travel': { run: () => { widgetCount++; } },
    } });
    const press = () => {
      let handled = false;
      f.page.addEventListener('keydown', event => { handled = f.registry.shortcut(gcodePreviewManifest.id, 'toggle-travel', event); }, { once: true });
      f.page.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true }));
      return handled;
    };
    try {
      expect(press()).toBe(true);
      await vi.waitFor(() => expect(pageCount).toBe(1));
      expect(widgetCount).toBe(0);
      dialogOpen = true;
      expect(press()).toBe(false);
      expect(pageCount).toBe(1);
    } finally { page.destroy(); widget.destroy(); f.unmountPage(); f.unmountWidget(); }
  });

  it('pins printer operations and reports failures after a guarded request', async () => {
    const f = fixture();
    const controls = previewControls(f.api);
    const observed: ActionContext[] = [];
    const page = controls.bind(f.page, { controls: {
      'exclude-object': {
        enabled: ctx => ctx.params.name === 'part-a',
        run: async ctx => { observed.push(ctx); throw new Error('request failed'); },
      },
    } });
    try {
      expect(await f.api.actions.view(f.page).invoke('exclude-object', { name: 'unknown' })).toBe('unavailable');
      expect(await f.api.actions.view(f.page).invoke('exclude-object', { name: 'part-a' })).toBe('failed');
      expect(observed[0]).toMatchObject({ printerId: 'printer-a', params: { name: 'part-a' } });
      expect(f.errors).toHaveBeenCalledTimes(1);
    } finally { page.destroy(); f.unmountPage(); f.unmountWidget(); }
  });

  it('cancels a pending view operation when its surface unmounts', async () => {
    const f = fixture();
    let finish!: () => void;
    const controller = previewControls(f.api).bind(f.page, { controls: {
      'reload-preview': { run: () => new Promise<void>(resolve => { finish = resolve; }) },
    } });
    const view = f.api.actions.view(f.page);
    const pending = view.invoke('reload-preview');
    f.unmountPage();
    finish();
    expect(await pending).toBe('cancelled');
    expect(await view.invoke('reload-preview')).toBe('unavailable');
    controller.destroy();
    f.unmountWidget();
  });
});

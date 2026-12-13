import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginApi } from '../../../plugin-sdk/src/types';
import { createActionRegistry, mountActionSurface } from '../../../host/src/core/action-registry.svelte';
import type { LoadedPlugin } from '../../../host/src/core/plugin-loader.svelte';
import { calibrationControls, openCalibrations, setupCalibrationsActions } from '../actions';
import { ensurePrinterTracker, stopPrinterTracker } from '../data/printer-tracker';
import { calibrationsManifest } from '../manifest';

/** Builds real host action surfaces so printer and view selection match production dispatch. */
function fixture() {
  const requests: Array<{ printerId: string; script: string }> = [];
  const subscriptions = new Map<string, (delta: { manual_probe?: { is_active?: boolean } }) => void>();
  const report = vi.fn();
  const registry = createActionRegistry({
    activePrinter: () => 'p1', page: () => 'calibrations', applies: () => true, report,
    createApi: (_manifest, actions) => ({
      printer: { id: 'p1', name: 'p1', url: '' },
      printers: [{ id: 'p1', name: 'p1', url: '' }, { id: 'p2', name: 'p2', url: '' }],
      onPrintersChange: () => () => {},
      actions,
      moonrakerFor: (printerId: string) => ({
        subscribe: (_objects: unknown, callback: (delta: { manual_probe?: { is_active?: boolean } }) => void) => {
          subscriptions.set(printerId, callback);
          return () => { subscriptions.delete(printerId); };
        },
        request: async (_method: string, params: { script: string }) => {
          requests.push({ printerId, script: params.script });
        },
      }),
    }) as unknown as PluginApi,
  });
  registry.prepare({ manifest: calibrationsManifest, module: { openCalibrations, setupCalibrationsActions }, source: 'core' } as LoadedPlugin)();
  const api = registry.apiFor(calibrationsManifest.id)!;
  const page = document.createElement('div');
  const widget = document.createElement('div');
  document.body.append(page, widget);
  const unmountPage = mountActionSurface(api, page, () => 'p2');
  const unmountWidget = mountActionSurface(api, widget, () => 'p1');
  return { api, registry, requests, subscriptions, report, page, widget, unmountPage, unmountWidget };
}

afterEach(() => { stopPrinterTracker(); document.body.replaceChildren(); });

describe('Calibrations action routing', () => {
  it('registers every existing shortcut as an action', () => {
    const f = fixture();
    try {
      for (const binding of calibrationsManifest.hotkeys ?? []) {
        expect(f.registry.has(calibrationsManifest.id, binding.action), binding.id).toBe(true);
      }
    } finally { f.unmountPage(); f.unmountWidget(); }
  });

  it('shares a manual probe operation between its button and shortcut on the captured printer', async () => {
    const f = fixture();
    ensurePrinterTracker(f.api);
    const button = document.createElement('button');
    f.page.append(button);
    try {
      expect(await f.api.actions.view(button).invoke('testz-up')).toBe('unavailable');
      f.subscriptions.get('p2')?.({ manual_probe: { is_active: true } });
      expect(await f.api.actions.view(button).invoke('testz-up')).toBe('done');
      expect(f.requests).toEqual([{ printerId: 'p2', script: 'TESTZ Z=+0.1' }]);

      let handled = false;
      button.addEventListener('keydown', event => {
        handled = f.registry.shortcut(calibrationsManifest.id, 'testz-up', event);
      }, { once: true });
      button.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true }));
      expect(handled).toBe(true);
      await vi.waitFor(() => expect(f.requests).toHaveLength(2));
      expect(f.requests[1]).toEqual({ printerId: 'p2', script: 'TESTZ Z=+0.1' });
    } finally { f.unmountPage(); f.unmountWidget(); }
  });

  it('routes tab actions only to their mounted page and rejects a stale selection', async () => {
    const f = fixture();
    const pageButton = document.createElement('button');
    f.page.append(pageButton);
    const seen: string[] = [];
    const control = calibrationControls(f.api).click(pageButton, {
      id: 'tab-mesh', run: () => { seen.push('page'); },
    });
    try {
      pageButton.click();
      await vi.waitFor(() => expect(seen).toEqual(['page']));
      expect(await f.api.actions.view(f.widget).invoke('tab-mesh')).toBe('unavailable');
      expect(await f.api.actions.view(pageButton).invoke('select-page-tab', { tab: 'missing' })).toBe('unavailable');
      control.destroy();
      expect(await f.api.actions.view(pageButton).invoke('tab-mesh')).toBe('unavailable');
    } finally { control.destroy(); f.unmountPage(); f.unmountWidget(); }
  });

  it('keeps an issued printer action alive after its button is removed', async () => {
    const f = fixture();
    const button = document.createElement('button');
    f.page.append(button);
    let finish!: () => void;
    const selected: string[] = [];
    const control = calibrationControls(f.api).click(button, {
      id: 'run-mesh-tool', target: 'printer',
      run: ctx => { selected.push(ctx.printerId!); return new Promise<void>(resolve => { finish = resolve; }); },
    });
    try {
      const pending = f.api.actions.view(button).invoke('run-mesh-tool');
      expect(await f.api.actions.view(button).invoke('run-mesh-tool')).toBe('busy');
      control.destroy();
      button.remove();
      finish();
      expect(await pending).toBe('done');
      expect(selected).toEqual(['p2']);
      expect(f.report).not.toHaveBeenCalled();
    } finally { control.destroy(); f.unmountPage(); f.unmountWidget(); }
  });
});

import { flushSync, mount, unmount, type Component } from 'svelte';
import { describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, MoonrakerProxyHandle, PluginActionsApi, PluginApi } from '../../../plugin-sdk/src/types';
import WithApi from '../../shared/file-table/__tests__/helpers/WithApi.svelte';
import HistoryPage from '../components/page/HistoryPage.svelte';
import HistoryFleetPanel from '../components/fleet/HistoryFleetPanel.svelte';
import { setupHistoryActions } from '../actions';
import { historyUi } from '../state/page-ui-state.svelte.ts';

// The fake supplies one completed job so both halves of the statistics tab render meaningful content.
function fakeApi(): PluginApi {
  const request = vi.fn(async (method: string) => {
    if (method === 'server.history.list') {
      return {
        jobs: [{
          job_id: '000001',
          filename: 'part.gcode',
          exists: true,
          status: 'completed',
          start_time: 100,
          end_time: 200,
          print_duration: 90,
          total_duration: 100,
          filament_used: 1000,
          metadata: { filament_type: 'PLA' },
          auxiliary_data: [],
        }],
      };
    }
    if (method === 'server.history.totals') {
      return { job_totals: { total_jobs: 1, total_time: 100, total_print_time: 90 } };
    }
    return {};
  });
  const handle = {
    request,
    readyState: 'open',
    httpBaseUrl: 'http://printer',
    authToken: null,
    subscribe: () => () => {},
    onNotify: () => () => {},
    onConnectionStatusChange: () => () => {},
    onReady: () => () => {},
    poll: () => () => {},
  } as unknown as MoonrakerProxyHandle;

  return {
    printer: { id: 'p-history-stats', name: 'Printer', url: 'http://printer' },
    printers: [{ id: 'p-history-stats', name: 'Printer', url: 'http://printer' }],
    moonrakerFor: () => handle,
    onPrinterChange: () => () => {},
    onPrintersChange: () => () => {},
    settingsFor: () => ({ get: () => undefined, set: () => {}, onChange: () => () => {} }),
    i18n: { t: (key: string) => key },
    theme: { current: 'dark' },
    onThemeChange: () => () => {},
    onLocaleChange: () => () => {},
    fleet: { publish: () => {}, retract: () => {} },
    extensions: {
      list: () => [],
      resolve: () => ({ mode: 'replacement', original: true, active: [], options: [], conflict: false }),
      onChange: () => () => {},
      invoke: async () => undefined,
    },
  } as unknown as PluginApi;
}

/** Install the same action lifecycle that the host provides before mounting History. */
function installActions(api: PluginApi, printerId: string, onInvoke?: (id: string) => void): () => void {
  const definitions = new Map<string, ActionDefinition>();
  const actions: PluginActionsApi = {
    register: (definition) => {
      definitions.set(definition.id, definition);
      return () => { definitions.delete(definition.id); };
    },
    view: () => ({ id: 'fixture', state: () => ({ enabled: true, busy: false }),
      invoke: async (id, params) => {
        onInvoke?.(id);
        const definition = definitions.get(id);
        if (!definition) return 'unavailable';
        const context: ActionContext = { printerId, pageId: 'history', viewId: 'fixture', params: params ?? {} };
        if (definition.isEnabled && !definition.isEnabled(context)) return 'unavailable';
        await definition.execute(context, new AbortController().signal);
        return 'done';
      } }),
    invalidate: () => {}, onChange: () => () => {},
  };
  Object.defineProperty(api, 'actions', { value: actions, configurable: true });
  return setupHistoryActions(api);
}

// Two microtasks allow the initial History request to settle before assertions.
async function renderPage() {
  historyUi.showHistorySeq = 0;
  historyUi.resetRequestSeq = 0;
  historyUi.resetDialogOpen = false;
  historyUi.activeTab = 'history';
  historyUi.tabOrder = ['history', 'stats'];
  const target = document.createElement('div');
  document.body.appendChild(target);
  const api = fakeApi();
  const invoked: string[] = [];
  const dispose = installActions(api, api.printer.id, id => invoked.push(id));
  const component = mount(WithApi, {
    target,
    props: {
      api,
      component: HistoryPage as unknown as Component<Record<string, unknown>>,
      props: {},
    },
  });
  await Promise.resolve();
  await Promise.resolve();
  flushSync();
  return { target, invoked, stop: () => { unmount(component); dispose(); target.remove(); } };
}

describe('History page tabs', () => {
  it('uses the same row action for pointer and keyboard activation', async () => {
    // jsdom does not implement native dialog top-layer methods used by the print card.
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      HTMLDialogElement.prototype.close = function () { this.open = false; };
    }
    const view = await renderPage();
    try {
      const row = view.target.querySelector<HTMLTableRowElement>('.history-view .row-file');
      expect(row).not.toBeNull();
      row?.click();
      flushSync();
      expect(view.invoked.at(-1)).toBe('file-open-row');
      expect(view.target.querySelector('.job-dialog[open]')).not.toBeNull();
      view.target.querySelector<HTMLButtonElement>('.job-dialog .icon-button')?.click();
      flushSync();
      row?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      flushSync();
      expect(view.invoked.at(-1)).toBe('file-open-row');
      expect(view.target.querySelector('.job-dialog[open]')).not.toBeNull();
    } finally {
      view.stop();
    }
  });

  it('starts with History and shows both independently scrollable statistics halves', async () => {
    const view = await renderPage();
    try {
      const historyTab = view.target.querySelector<HTMLButtonElement>('[data-tab="history"]');
      const statsTab = view.target.querySelector<HTMLButtonElement>('[data-tab="stats"]');
      expect(historyTab?.getAttribute('aria-selected')).toBe('true');
      expect(view.target.querySelector('.history-view .ft-card.embedded')).not.toBeNull();
      expect(view.target.querySelector('.history-view .page-header')).toBeNull();
      expect(view.target.querySelector('.history-tabs-card .tabrow .ha-search')).not.toBeNull();

      statsTab?.click();
      flushSync();

      expect(statsTab?.getAttribute('aria-selected')).toBe('true');
      expect(view.target.querySelector('.stats-combined .printer-pane .printer-scroll')).not.toBeNull();
      expect(view.target.querySelector('.stats-combined .materials .materials-scroll')).not.toBeNull();
      expect(view.target.querySelector('.history-tabs-card .tabrow .ha-search')).toBeNull();
      const reset = view.target.querySelector<HTMLButtonElement>('[aria-label="stats.reset"]');
      expect(reset).not.toBeNull();
      reset?.click();
      flushSync();
      expect(view.target.querySelector('[role="alertdialog"]')).not.toBeNull();
      view.target.querySelector<HTMLButtonElement>('[role="alertdialog"] .btn-secondary')?.click();
      flushSync();
      expect(view.target.querySelectorAll('.history-tabs-card')).toHaveLength(1);

      historyUi.showHistoryPrinterId = 'p-history-stats';
      historyUi.showHistorySeq++;
      await Promise.resolve();
      flushSync();
      expect(historyTab?.getAttribute('aria-selected')).toBe('true');
    } finally {
      view.stop();
    }
  });
});

describe('History fleet statistics', () => {
  it('opens the shared statistics for the card printer even when another printer is active', async () => {
    const base = fakeApi();
    const moonrakerFor = vi.fn(() => base.moonrakerFor('p-card'));
    const api = {
      ...base,
      printers: [...base.printers, { id: 'p-card', name: 'Card printer', url: 'http://card' }],
      moonrakerFor,
    } as PluginApi;
    const dispose = installActions(api, 'p-card');
    const target = document.createElement('div');
    document.body.appendChild(target);
    const component = mount(WithApi, {
      target,
      props: {
        api,
        component: HistoryFleetPanel as unknown as Component<Record<string, unknown>>,
        props: { params: { printerId: 'p-card' } },
      },
    });
    try {
      expect(target.querySelector('[role="dialog"]')).toBeNull();
      target.querySelector<HTMLButtonElement>('button')?.click();
      await Promise.resolve();
      await Promise.resolve();
      flushSync();
      expect(target.querySelector('[role="dialog"]')).not.toBeNull();
      expect(target.querySelector('.printer-pane')).not.toBeNull();
      expect(target.querySelector('.materials')).not.toBeNull();
      expect(moonrakerFor).toHaveBeenCalledWith('p-card');
      expect(moonrakerFor).not.toHaveBeenCalledWith('p-history-stats');
    } finally {
      unmount(component);
      dispose();
      target.remove();
    }
  });
});

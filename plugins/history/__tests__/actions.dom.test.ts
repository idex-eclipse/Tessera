import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionContext, PluginApi } from '../../../plugin-sdk/src/types';
import { createActionRegistry, mountActionSurface } from '../../../host/src/core/action-registry.svelte';
import type { LoadedPlugin } from '../../../host/src/core/plugin-loader.svelte';
import { getRefreshTick } from '../../shared/file-table/file-table-state.svelte';
import { HISTORY_SCOPE, invokeHistoryControl, openHistory, setupHistoryActions } from '../actions';
import { historyManifest } from '../manifest';
import { historyUi } from '../state/page-ui-state.svelte';

/** Use the host registry to exercise printer capture, busy state and surface cancellation. */
function fixture() {
  const errors = vi.fn();
  const registry = createActionRegistry({
    activePrinter: () => 'printer-a', page: () => 'history', applies: () => true,
    report: errors,
    createApi: (_manifest, actions) => ({
      pluginId: '@core/history', printer: { id: 'printer-a' }, actions,
    }) as PluginApi,
  });
  registry.prepare({ manifest: historyManifest, module: { openHistory, setupHistoryActions } } as LoadedPlugin)();
  const api = registry.apiFor(historyManifest.id)!;
  const page = document.createElement('button');
  const card = document.createElement('button');
  document.body.append(page, card);
  const unmountPage = mountActionSurface(api, page, () => 'printer-a');
  const unmountCard = mountActionSurface(api, card, () => 'printer-b');
  return { api, registry, errors, page, card, unmountPage, unmountCard };
}

afterEach(() => {
  historyUi.resetDialogOpen = false;
  historyUi.jobDialogOpen = false;
  historyUi.refreshSeq = 0;
  historyUi.refreshPrinterId = '';
  document.body.replaceChildren();
});

describe('History action routing', () => {
  it('refreshes only the printer captured by the originating surface', async () => {
    const f = fixture();
    const beforeCard = getRefreshTick(f.api, HISTORY_SCOPE, 'printer-b');
    const beforePage = getRefreshTick(f.api, HISTORY_SCOPE, 'printer-a');
    await f.api.actions.view(f.card).invoke('refresh-history');
    expect(getRefreshTick(f.api, HISTORY_SCOPE, 'printer-b')).toBe(beforeCard + 1);
    expect(getRefreshTick(f.api, HISTORY_SCOPE, 'printer-a')).toBe(beforePage);
    expect(historyUi.refreshPrinterId).toBe('printer-b');
    f.unmountPage(); f.unmountCard();
  });

  it('passes stable job parameters and reports a duplicate printer command as busy', async () => {
    const f = fixture();
    let finish!: () => void;
    const seen: ActionContext[] = [];
    const pending = invokeHistoryControl(f.api, f.card, 'save-note', async (context) => {
      seen.push(context!);
      await new Promise<void>(resolve => { finish = resolve; });
    }, { jobId: '000001' }, 'printer');
    expect(seen[0]).toMatchObject({ printerId: 'printer-b', params: { jobId: '000001' } });
    const duplicate = vi.fn();
    await invokeHistoryControl(f.api, f.card, 'save-note', duplicate, { jobId: '000002' }, 'printer');
    expect(duplicate).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(f.errors).not.toHaveBeenCalled();
    f.unmountPage(); f.unmountCard();
  });

  it('cancels a view command when its owning page unmounts', async () => {
    const f = fixture();
    let finish!: () => void;
    const signals: AbortSignal[] = [];
    const pending = invokeHistoryControl(f.api, f.page, 'select-tab', async (_context, signal) => {
      if (signal) signals.push(signal);
      await new Promise<void>(resolve => { finish = resolve; });
    }, { tab: 'stats' });
    f.unmountPage();
    expect(signals[0]?.aborted).toBe(true);
    finish();
    await pending;
    f.unmountCard();
  });
});

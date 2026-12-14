import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActionContext, PluginApi } from '../../../plugin-sdk/src/types';
import { createActionRegistry, mountActionSurface } from '../../../host/src/core/action-registry.svelte';
import type { LoadedPlugin } from '../../../host/src/core/plugin-loader.svelte';
import { getRefreshTick, registerSearchField } from '../../shared/file-table/file-table-state.svelte';
import { canOpenJobs, invokeJobsControl, JOBS_PAGE_SCOPE, openJobs, setupJobsActions } from '../actions';
import { jobsManifest } from '../manifest';

/** Use the host registry so printer capture and view cancellation match production. */
function fixture() {
  const errors = vi.fn();
  const registry = createActionRegistry({
    activePrinter: () => 'printer-a', page: () => 'jobs', applies: () => true,
    report: errors,
    createApi: (_manifest, actions) => ({
      pluginId: '@core/jobs', printer: { id: 'printer-a' }, actions,
    }) as PluginApi,
  });
  registry.prepare({ manifest: jobsManifest, module: { openJobs, canOpenJobs, setupJobsActions } } as LoadedPlugin)();
  const api = registry.apiFor(jobsManifest.id)!;
  const page = document.createElement('button');
  const fleet = document.createElement('button');
  document.body.append(page, fleet);
  const unmountPage = mountActionSurface(api, page, () => 'printer-a');
  const unmountFleet = mountActionSurface(api, fleet, () => 'printer-b');
  return { api, errors, page, fleet, unmountPage, unmountFleet };
}

afterEach(() => document.body.replaceChildren());

describe('Jobs action routing', () => {
  it('refreshes only the printer captured by its mounted page', async () => {
    const f = fixture();
    const off = registerSearchField(f.api, JOBS_PAGE_SCOPE, 'printer-a');
    const beforePage = getRefreshTick(f.api, JOBS_PAGE_SCOPE, 'printer-a');
    const beforeFleet = getRefreshTick(f.api, JOBS_PAGE_SCOPE, 'printer-b');
    await f.api.actions.view(f.page).invoke('refresh-jobs');
    expect(getRefreshTick(f.api, JOBS_PAGE_SCOPE, 'printer-a')).toBe(beforePage + 1);
    expect(getRefreshTick(f.api, JOBS_PAGE_SCOPE, 'printer-b')).toBe(beforeFleet);
    off(); f.unmountPage(); f.unmountFleet();
  });

  it('passes the fleet printer and stable file params to a control', async () => {
    const f = fixture();
    const seen: ActionContext[] = [];
    await invokeJobsControl(f.api, f.fleet, 'file-queue', context => { seen.push(context!); },
      { root: 'gcodes', path: 'part.gcode' }, 'printer');
    expect(seen[0]).toMatchObject({ printerId: 'printer-b', params: { root: 'gcodes', path: 'part.gcode' } });
    expect(f.errors).not.toHaveBeenCalled();
    f.unmountPage(); f.unmountFleet();
  });

  it('cancels a view command when its owning page unmounts', async () => {
    const f = fixture();
    let finish!: () => void;
    const signals: AbortSignal[] = [];
    const pending = invokeJobsControl(f.api, f.page, 'tmf-close', async (_context, signal) => {
      if (signal) signals.push(signal);
      await new Promise<void>(resolve => { finish = resolve; });
    });
    f.unmountPage();
    expect(signals[0]?.aborted).toBe(true);
    finish();
    await pending;
    f.unmountFleet();
  });
});

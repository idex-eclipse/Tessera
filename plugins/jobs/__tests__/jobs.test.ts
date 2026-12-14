import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, PluginApi } from '../../../plugin-sdk/src/types';
import { createHostHotkeys } from '../../../host/src/core/host-hotkeys';
import { analyzeHotkeys } from '../../../host/src/core/hotkeys';
import { fakeHostHotkeyDeps } from '../../../host/src/core/__tests__/helpers/host-hotkey-deps';
import { configManifest } from '../../config/manifest';
import { createFileOps } from '../../shared/file-table/file-ops';
import { getRefreshTick, getSearchFocusTick, registerSearchField } from '../../shared/file-table/file-table-state.svelte';
import { editorUi } from '../../shared/text-editor-dialog/editor-state.svelte';
import { guardNo3mfPrint } from '../guards';
import { JOBS_PAGE_SCOPE, canOpenJobs, openJobs, setupJobsActions } from '../actions';
import { inspectUrl, is3mf, jobsCustomAction, jobsMenuItems } from '../lib/jobs-menu';
import { jobsManifest } from '../manifest';
import { acquireJobsModal, resetJobsModalForTests } from '../state/page-ui-state.svelte';

const DENY = { action: 'deny', reasonKey: 'jobs.guard.three_mf_not_printable' };
const ALLOW = { action: 'allow' };

afterEach(() => {
  editorUi.openCount = 0;
  resetJobsModalForTests();
  vi.unstubAllGlobals();
});

const i18n = { t: (k: string) => k, locale: 'en' } as PluginApi['i18n'];
const file = (path: string) => ({ root: 'gcodes', path, isDir: false });
const ids = (items: Array<{ id: string }>) => items.map((i) => i.id);

describe('guard jobs-no-3mf-print', () => {
  it('denies starting a print of a .3mf, case-insensitively', () => {
    expect(guardNo3mfPrint({ method: 'printer.print.start', params: { filename: 'dir/Part.3MF' } })).toEqual(DENY);
    expect(guardNo3mfPrint({ method: 'printer.print.start', params: { filename: 'part.3mf ' } })).toEqual(DENY);
  });

  it('denies queueing when ANY file in the batch is a .3mf', () => {
    expect(
      guardNo3mfPrint({ method: 'server.job_queue.post_job', params: { filenames: ['a.gcode', 'b.3mf'] } }),
    ).toEqual(DENY);
  });

  it('allows ordinary gcode, lookalike names, other methods and missing params', () => {
    expect(guardNo3mfPrint({ method: 'printer.print.start', params: { filename: 'a.gcode' } })).toEqual(ALLOW);
    expect(guardNo3mfPrint({ method: 'printer.print.start', params: { filename: 'a.3mf.gcode' } })).toEqual(ALLOW);
    expect(guardNo3mfPrint({ method: 'server.job_queue.post_job', params: { filenames: ['a.gcode'] } })).toEqual(ALLOW);
    expect(guardNo3mfPrint({ method: 'server.job_queue.post_job', params: { filenames: 'b.3mf' } })).toEqual(ALLOW);
    expect(guardNo3mfPrint({ method: 'server.files.delete_file', params: { path: 'gcodes/a.3mf' } })).toEqual(ALLOW);
    expect(guardNo3mfPrint({ method: 'printer.print.start', params: undefined })).toEqual(ALLOW);
  });
});

describe('jobs menu', () => {
  it('a gcode file gets the full menu; print is disabled while Klipper is not ready', () => {
    const ready = jobsMenuItems(i18n, file('a.gcode'), false, true);
    expect(ids(ready)).toEqual(['print', 'queue', 'edit', 'meta', 'preview', 'zip', 'download', 'rename', 'copy', 'delete']);
    expect(ready[0]!.disabled).toBeUndefined();

    const notReady = jobsMenuItems(i18n, file('a.gcode'), false, false);
    expect(notReady[0]).toMatchObject({ id: 'print', disabled: true });
  });

  it('a .3mf has no queue/preview/meta/edit; its "print" opens the inspector even if Klipper is not ready', () => {
    const items = jobsMenuItems(i18n, file('x.3mf'), false, false);
    expect(ids(items)).toEqual(['print', 'zip', 'download', 'rename', 'copy', 'delete']);
    expect(items[0]).toMatchObject({ label: 'jobs.open3mf' });
    expect(items[0]!.disabled).toBeUndefined();
  });

  it('directories get the short menu', () => {
    expect(ids(jobsMenuItems(i18n, { root: 'gcodes', path: 'd', isDir: true }, true, true))).toEqual(['zip', 'rename', 'delete']);
  });
});

describe('jobsCustomAction', () => {
  function setup() {
    const request = vi.fn(async () => ({}));
    const moonrakerFor = vi.fn(() => ({ request }));
    const api = { printer: { id: 'p 1' }, moonrakerFor } as unknown as PluginApi;
    const ops = { startPrint: vi.fn(async () => {}), refreshMetadata: vi.fn(async () => {}) };
    const location = { hash: '' };
    vi.stubGlobal('location', location);
    return { api, ops, request, location, moonrakerFor };
  }

  it('starts a gcode print only when Klipper is ready', async () => {
    const { api, ops } = setup();
    await jobsCustomAction(api, ops, 'print', file('a.gcode'), false);
    expect(ops.startPrint).not.toHaveBeenCalled();
    await jobsCustomAction(api, ops, 'print', file('a.gcode'), true);
    expect(ops.startPrint).toHaveBeenCalledTimes(1);
  });

  it('sends a .3mf "print" to the Jobs page inspector instead of printer.print.start', async () => {
    const { api, ops, location } = setup();
    await jobsCustomAction(api, ops, 'print', file('dir/x y.3mf'), true);
    expect(ops.startPrint).not.toHaveBeenCalled();
    expect(location.hash).toBe(inspectUrl('p 1', 'dir/x y.3mf'));
    expect(location.hash).toBe('#/p/p%201/jobs?inspect=dir%2Fx%20y.3mf');
  });

  it('refuses to queue a .3mf, queues gcode', async () => {
    const { api, ops, request } = setup();
    await expect(jobsCustomAction(api, ops, 'queue', file('x.3mf'), true)).rejects.toThrow(/3MF/);
    expect(request).not.toHaveBeenCalled();

    await jobsCustomAction(api, ops, 'queue', file('a.gcode'), true);
    expect(request).toHaveBeenCalledWith('server.job_queue.post_job', { filenames: ['a.gcode'], reset: false });
  });

  it('routes fleet queue and preview actions to the explicit printer', async () => {
    const { api, ops, location, moonrakerFor } = setup();
    await jobsCustomAction(api, ops, 'queue', file('fleet.gcode'), true, 'p2');
    expect(moonrakerFor).toHaveBeenCalledWith('p2');
    await jobsCustomAction(api, ops, 'preview', file('fleet.gcode'), true, 'p2');
    expect(location.hash).toContain('#/p/p2/gcode-preview');
  });

  it('is3mf matches only the extension', () => {
    expect(is3mf('a.3mf')).toBe(true);
    expect(is3mf('A.3MF')).toBe(true);
    expect(is3mf('a.3mf.gcode')).toBe(false);
    expect(is3mf('3mf')).toBe(false);
  });
});

describe('hotkeys', () => {
  /** Exercise the same synchronous availability check used before key consumption. */
  function fixture() {
    const definitions = new Map<string, ActionDefinition>();
    const api = { printer: { id: 'p1' }, actions: {
      register: (definition: ActionDefinition) => {
        definitions.set(definition.id, definition);
        return () => { definitions.delete(definition.id); };
      }, invalidate: () => {},
    } } as unknown as PluginApi;
    const dispose = setupJobsActions(api);
    const context: ActionContext = { printerId: 'p1', pageId: 'jobs', viewId: 'page', params: {} };
    return { api, context, definitions, dispose };
  }

  it('focuses and refreshes the mounted page table for the captured printer', () => {
    const f = fixture();
    expect(f.definitions.get('find-job')!.isEnabled?.(f.context)).toBe(false);
    const off = registerSearchField(f.api, JOBS_PAGE_SCOPE, 'p1');
    const beforeFocus = getSearchFocusTick(f.api, JOBS_PAGE_SCOPE, 'p1');
    const beforeRefresh = getRefreshTick(f.api, JOBS_PAGE_SCOPE, 'p1');
    expect(f.definitions.get('find-job')!.isEnabled?.(f.context)).toBe(true);
    f.definitions.get('find-job')!.execute(f.context, new AbortController().signal);
    f.definitions.get('refresh-jobs')!.execute(f.context, new AbortController().signal);
    expect(getSearchFocusTick(f.api, JOBS_PAGE_SCOPE, 'p1')).toBe(beforeFocus + 1);
    expect(getRefreshTick(f.api, JOBS_PAGE_SCOPE, 'p1')).toBe(beforeRefresh + 1);
    off(); f.dispose();
  });

  it('does not consume shortcuts while the editor or inspector is open', () => {
    const f = fixture();
    const off = registerSearchField(f.api, JOBS_PAGE_SCOPE, 'p1');
    editorUi.openCount = 1;
    expect(f.definitions.get('find-job')!.isEnabled?.(f.context)).toBe(false);
    expect(canOpenJobs(f.api, f.context)).toBe(false);
    editorUi.openCount = 0;
    const releaseModal = acquireJobsModal();
    expect(f.definitions.get('find-job')!.isEnabled?.(f.context)).toBe(false);
    expect(f.definitions.get('refresh-jobs')!.isEnabled?.(f.context)).toBe(false);
    expect(canOpenJobs(f.api, f.context)).toBe(false);
    releaseModal();
    expect(canOpenJobs(f.api, f.context)).toBe(true);
    off(); f.dispose();
  });
});

describe('manifest', () => {
  it('registers the compact Jobs fleet launcher', () => {
    expect(jobsManifest.printerPanels).toEqual([
      expect.objectContaining({ id: 'fleet-jobs', defaultSize: { w: 4, h: 1 } }),
    ]);
  });

  it('exports its guard and action handlers', () => {
    const exported = { guardNo3mfPrint, openJobs, canOpenJobs, setupJobsActions } as Record<string, unknown>;
    for (const g of jobsManifest.guards ?? []) expect(typeof exported[g.handler]).toBe('function');
    for (const a of jobsManifest.actions ?? []) expect(typeof exported[a.handler]).toBe('function');
    expect(jobsManifest.setupActions).toBe('setupJobsActions');
    expect(jobsManifest.pluginApi).toBe('1.3');
  });

  it('does not conflict with the host keys, nor with the config plugin (same Ctrl+F on different pages)', () => {
    const asEntries = (m: typeof jobsManifest) =>
      (m.hotkeys ?? []).map((contribution) => ({ pluginId: m.id, contribution: { ...contribution } }));
    const host = createHostHotkeys({
      ...fakeHostHotkeyDeps(),
    }).map((h) => ({
      pluginId: '@host',
      contribution: { id: h.id, keys: h.keys, scope: 'global' as const, handler: h.id },
    }));

    const analysis = analyzeHotkeys([...host, ...asEntries(jobsManifest), ...asEntries(configManifest)]);
    expect(analysis.invalid).toEqual([]);
    expect(analysis.conflicts).toEqual([]);
  });
});

describe('file-ops readBlob', () => {
  it('sends the Bearer token when downloading a project file', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) }));
    vi.stubGlobal('fetch', fetchMock);
    const api = { printer: { id: 'p1' }, moonrakerFor: () => ({ httpBaseUrl: 'http://pr:7125', authToken: 'tok' }) } as unknown as PluginApi;

    await createFileOps(api).readBlob(file('a b.3mf'));

    const [url, init] = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0]!;
    expect(url).toBe('http://pr:7125/server/files/gcodes/a%20b.3mf');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('keeps a fleet helper bound to its explicit printer after the active tab changes', async () => {
    const request = vi.fn(async () => ({}));
    const moonrakerFor = vi.fn(() => ({ request }));
    const api = { printer: { id: 'p1' }, moonrakerFor } as unknown as PluginApi;
    const ops = createFileOps(api, 'p2');
    api.printer.id = 'p3';

    await ops.startPrint(file('fleet.gcode'));

    expect(moonrakerFor).toHaveBeenLastCalledWith('p2');
    expect(request).toHaveBeenCalledWith('printer.print.start', { filename: 'fleet.gcode' });
  });
});

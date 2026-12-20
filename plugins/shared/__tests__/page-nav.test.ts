import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../plugin-sdk/src/types';
import { openCalibrations } from '../../calibrations/actions';
import { calibrationsManifest } from '../../calibrations/manifest';
import { openConfig } from '../../config/actions';
import { openPreview } from '../../gcode-preview/actions';
import { gcodePreviewManifest } from '../../gcode-preview/manifest';
import { configManifest } from '../../config/manifest';
import { openHistory } from '../../history/actions';
import { historyManifest } from '../../history/manifest';
import { openJobs } from '../../jobs/actions';
import { jobsManifest } from '../../jobs/manifest';
import { openMachine } from '../../system/actions';
import { systemManifest } from '../../system/manifest';
import { openPluginPage, pageHash } from '../page-nav';

afterEach(() => {
  vi.unstubAllGlobals();
});

const api = (id: string) => ({ printer: { id } }) as unknown as PluginApi;

describe('openPluginPage', () => {
  it('builds an encoded hash route and ignores a missing active printer', () => {
    const location = { hash: '' };
    vi.stubGlobal('location', location);

    expect(pageHash('p 1', 'my/page')).toBe('#/p/p%201/my%2Fpage');

    openPluginPage(api('p1'), 'jobs');
    expect(location.hash).toBe('#/p/p1/jobs');

    location.hash = '';
    openPluginPage(api(''), 'jobs');
    expect(location.hash).toBe('');
  });
});

it('opens Machine for the printer captured by its action', () => {
  const location = { hash: '' };
  vi.stubGlobal('location', location);
  expect(systemManifest.hotkeys?.find(key => key.id === 'open-machine')).toMatchObject({
    scope: 'global', keys: 'M', action: 'open-machine',
  });
  openMachine(api('other'), { printerId: 'printer-1', pageId: null, viewId: null, params: {} });
  expect(location.hash).toBe('#/p/printer-1/machine');
});

it('opens Config for the printer captured by its action', () => {
  const location = { hash: '' };
  vi.stubGlobal('location', location);
  expect(configManifest.hotkeys?.find(key => key.id === 'open-config')).toMatchObject({
    scope: 'global', keys: 'Shift+C', action: 'open-config',
  });
  openConfig(api('other'), { printerId: 'printer-1', pageId: null, viewId: null, params: {} });
  expect(location.hash).toBe('#/p/printer-1/config');
});

it('opens History for the printer captured by its action', () => {
  const location = { hash: '' };
  vi.stubGlobal('location', location);
  expect(historyManifest.hotkeys?.find(key => key.id === 'open-history')).toMatchObject({
    scope: 'global', keys: 'H', action: 'open-history',
  });
  openHistory(api('other'), { printerId: 'printer-1', pageId: null, viewId: null, params: {} });
  expect(location.hash).toBe('#/p/printer-1/history');
});

it('opens Jobs for the printer captured by its action', () => {
  const location = { hash: '' };
  vi.stubGlobal('location', location);
  expect(jobsManifest.hotkeys?.find(key => key.id === 'open-jobs')).toMatchObject({
    scope: 'global', keys: 'J', action: 'open-jobs',
  });
  openJobs(api('other'), { printerId: 'printer-1', pageId: null, viewId: null, params: {} });
  expect(location.hash).toBe('#/p/printer-1/jobs');
});

it('opens Calibrations on the printer captured by its action', () => {
  const location = { hash: '' };
  vi.stubGlobal('location', location);
  expect(calibrationsManifest.hotkeys?.find(key => key.id === 'open-calibrations')).toMatchObject({
    scope: 'global', keys: 'Shift+A', action: 'open-calibrations',
  });
  openCalibrations(api('other'), { printerId: 'printer-1', pageId: null, viewId: null, params: {} });
  expect(location.hash).toBe('#/p/printer-1/calibrations');
});

it('opens G-code preview on the printer captured by its action', () => {
  const location = { hash: '' };
  vi.stubGlobal('location', location);
  expect(gcodePreviewManifest.hotkeys?.find(key => key.id === 'open-preview')).toMatchObject({
    scope: 'global', keys: 'G', action: 'open-preview',
  });
  openPreview(api('other'), { printerId: 'printer-1', pageId: null, viewId: null, params: { file: 'gcodes/a b.gcode' } });
  expect(location.hash).toBe('#/p/printer-1/gcode-preview?file=gcodes%2Fa%20b.gcode');
});

describe('system upload hotkeys', () => {
  it('keep their global assignments and route through actions', () => {
    const byId = Object.fromEntries((systemManifest.hotkeys ?? []).map((h) => [h.id, h]));
    expect(byId['upload-file']).toMatchObject({ scope: 'global', keys: 'U', action: 'upload-file' });
    expect(byId['toggle-print-after']).toMatchObject({ scope: 'global', keys: 'P', action: 'toggle-print-after' });
  });
});

import { describe, expect, it } from 'vitest';
import type { RestartAttempt } from '../../shared/file-table/config-restart-monitor';
import type { ConfigEditorSession } from '../state/editor-session.svelte';
import { buildConfigFleetIndex, CONFIG_FLEET_TAGS } from '../lib/fleet-index';

/** Use a complete session shape so the filter follows the real editor contract. */
function session(): ConfigEditorSession {
  return {
    tabs: [], activeId: null, expanded: false, busy: false, closePrompt: false,
    tabCloseId: null, error: null, moonrakerRestartPending: false,
  };
}

describe('Config Fleet index', () => {
  it('tracks editable text on the owning printer without publishing file contents', () => {
    const current = session();
    current.tabs.push({
      id: 'config/notes.txt', ref: { root: 'config', path: 'notes.txt', isDir: false },
      kind: 'text', content: 'new secret text', saved: 'old', readonly: false, loading: false,
    });
    expect(buildConfigFleetIndex(current, null, false)).toEqual({
      tags: [CONFIG_FLEET_TAGS.unsaved], searchText: '',
    });
    current.tabs[0]!.saved = current.tabs[0]!.content;
    expect(buildConfigFleetIndex(current, null, false).tags).toEqual([]);
    current.tabs[0]!.content = 'another edit';
    current.tabs[0]!.readonly = true;
    expect(buildConfigFleetIndex(current, null, false).tags).toEqual([]);
  });

  it('combines a pending save with edits and ignores Moonraker-only state', () => {
    const current = session();
    current.moonrakerRestartPending = true;
    expect(buildConfigFleetIndex(current, null, false).tags).toEqual([]);
    expect(buildConfigFleetIndex(current, null, true).tags).toEqual([CONFIG_FLEET_TAGS.restart]);
    current.tabs.push({
      id: 'config/a.cfg', ref: { root: 'config', path: 'a.cfg', isDir: false },
      kind: 'text', content: 'new', saved: 'old', readonly: false, loading: false,
    });
    expect(buildConfigFleetIndex(current, null, true).tags).toEqual([
      CONFIG_FLEET_TAGS.unsaved, CONFIG_FLEET_TAGS.restart,
    ]);
  });

  it.each(['checking', 'failed', 'unconfirmed', 'commandError'] as const)(
    'shows an unresolved %s attempt until dismissed', (phase) => {
      const attempt = { phase } as RestartAttempt;
      expect(buildConfigFleetIndex(session(), attempt, false).tags).toEqual([CONFIG_FLEET_TAGS.restart]);
      expect(buildConfigFleetIndex(session(), null, false).tags).toEqual([]);
    },
  );

  it('removes the restart tag after a confirmed ready', () => {
    expect(buildConfigFleetIndex(session(), { phase: 'ready' } as RestartAttempt, false).tags).toEqual([]);
  });
});

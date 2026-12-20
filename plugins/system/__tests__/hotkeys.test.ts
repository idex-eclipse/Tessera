import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ActionContext, ActionDefinition, PluginApi } from '../../../plugin-sdk/src/types';
import { fakeHostHotkeyDeps } from '../../../host/src/core/__tests__/helpers/host-hotkey-deps';
import { createHostHotkeys } from '../../../host/src/core/host-hotkeys';
import { analyzeHotkeys } from '../../../host/src/core/hotkeys';
import { bindSystemPage, bindSystemPanel, openSystemMonitoring, setupSystemActions } from '../actions';
import { systemManifest } from '../manifest';
import { moveSystemTab, systemUiState } from '../state/system-ui-state.svelte';

const context: ActionContext = { printerId: 'printer-1', pageId: 'machine', viewId: null, params: {} };

/** A registry stub checks actual System registrations without bypassing setupActions. */
function registeredActions() {
  const definitions = new Map<string, ActionDefinition>();
  const api = { actions: {
    register(definition: ActionDefinition) {
      definitions.set(definition.id, definition);
      return () => { definitions.delete(definition.id); };
    },
    invalidate: vi.fn(),
  } } as unknown as PluginApi;
  const dispose = setupSystemActions(api);
  return { api, definitions, dispose };
}

afterEach(() => {
  systemUiState.activeTab = 'overview';
  systemUiState.tabOrder = ['overview', 'monitoring', 'maintenance'];
  vi.unstubAllGlobals();
});

describe('System Action API shortcuts', () => {
  it('keeps N with the host and has no emergency-stop shortcut', () => {
    expect((systemManifest.hotkeys ?? []).map(key => key.keys)).not.toContain('N');
    expect(JSON.stringify(systemManifest.hotkeys)).not.toMatch(/estop|emergency/i);
  });

  it('keeps existing IDs and combinations without conflicting with host keys', () => {
    expect((systemManifest.hotkeys ?? []).map(key => [key.id, key.keys, key.action])).toEqual([
      ['open-machine', 'M', 'open-machine'],
      ['upload-file', 'U', 'upload-file'],
      ['toggle-print-after', 'P', 'toggle-print-after'],
      ['refresh-machine', 'Alt+R', 'refresh-machine'],
      ['tab-overview', 'Alt+1', 'tab-overview'],
      ['tab-monitoring', 'Alt+2', 'tab-monitoring'],
      ['tab-maintenance', 'Alt+3', 'tab-maintenance'],
      ['tab-left', 'Alt+ArrowLeft', 'tab-left'],
      ['tab-right', 'Alt+ArrowRight', 'tab-right'],
    ]);
    const host = createHostHotkeys({ ...fakeHostHotkeyDeps(), notifications: { toggle: () => {} } }).map(key => ({
      pluginId: '@host', contribution: { id: key.id, keys: key.keys, scope: 'global' as const, handler: key.id },
    }));
    const mine = (systemManifest.hotkeys ?? []).map(contribution => ({ pluginId: systemManifest.id, contribution }));
    const analysis = analyzeHotkeys([...host, ...mine]);
    expect(analysis.invalid).toEqual([]);
    expect(analysis.conflicts).toEqual([]);
  });

  it('uses the mounted Machine page for refresh and tab shortcuts', async () => {
    const { api, definitions, dispose } = registeredActions();
    const refresh = vi.fn(async () => {});
    const select = vi.fn();
    const unbind = bindSystemPage(api, {
      element: { isConnected: true } as Element,
      printerId: () => 'printer-1', refresh, select,
      hasTab: id => ['overview', 'monitoring', 'maintenance'].includes(id),
    });
    expect(definitions.get('refresh-machine')?.isEnabled?.(context)).toBe(true);
    await definitions.get('refresh-machine')?.execute(context, new AbortController().signal);
    await definitions.get('tab-monitoring')?.execute(context, new AbortController().signal);
    expect(refresh).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledWith('monitoring');
    expect(definitions.get('refresh-machine')?.isEnabled?.({ ...context, printerId: 'other' })).toBe(false);
    unbind();
    expect(definitions.get('refresh-machine')?.isEnabled?.(context)).toBe(false);
    dispose();
  });

  it('keeps U and P tied to the mounted right panel', async () => {
    const { api, definitions, dispose } = registeredActions();
    const pick = vi.fn();
    const togglePrintAfter = vi.fn();
    expect(definitions.get('upload-file')?.isEnabled?.(context)).toBe(false);
    const unbind = bindSystemPanel(api, {
      element: { isConnected: true } as Element, pick, togglePrintAfter,
      canPick: () => true, canTogglePrintAfter: () => true,
    });
    await definitions.get('upload-file')?.execute(context, new AbortController().signal);
    await definitions.get('toggle-print-after')?.execute(context, new AbortController().signal);
    expect(pick).toHaveBeenCalledOnce();
    expect(togglePrintAfter).toHaveBeenCalledOnce();
    unbind();
    expect(definitions.get('upload-file')?.isEnabled?.(context)).toBe(false);
    dispose();
  });

  it('preserves visual LTR and RTL movement through extension tabs', () => {
    systemUiState.tabOrder = ['overview', 'monitoring', 'maintenance', 'extension/details'];
    systemUiState.activeTab = 'monitoring';
    moveSystemTab('left', false);
    expect(systemUiState.activeTab).toBe('overview');
    moveSystemTab('left', false);
    expect(systemUiState.activeTab).toBe('extension/details');
    systemUiState.activeTab = 'monitoring';
    moveSystemTab('left', true);
    expect(systemUiState.activeTab).toBe('maintenance');
  });

  it('opens a notification for its recorded printer', () => {
    const location = { hash: '' };
    vi.stubGlobal('location', location);
    openSystemMonitoring({} as PluginApi, { ...context, printerId: 'printer 2' });
    expect(location.hash).toBe('#/p/printer%202/machine?section=monitoring');
  });
});

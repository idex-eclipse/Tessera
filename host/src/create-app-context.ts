import { createFleetIndex } from './core/fleet-index.svelte.ts';
import { createLayoutEditor } from './core/layout-editor.svelte.ts';
import { createHotkeyManager } from './core/hotkey-manager.svelte.ts';
import { createExtensionHost } from './core/extension-host.svelte.ts';
import { createHostHotkeys } from './core/host-hotkeys.ts';
import { createNotificationCenter } from './core/notification-center.svelte.ts';
import { getPluginApi } from './core/plugin-api-cache.ts';
import type { AppContext } from './app-context';
import { createPluginApi } from './core/plugin-api-factory';
import { createActionRegistry } from './core/action-registry.svelte';
import { GuardError } from './core/guard-agent';

/** Builds the runtime before loading modules so activation hooks can use their full PluginApi. */
export function createAppContext(deps: Pick<AppContext, 'settings' | 'printerManager' | 'registry' | 'ui' | 'i18n' | 'loader' | 'router'>): AppContext {
  const { settings, printerManager, registry, ui, i18n, loader, router } = deps;
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

  const editor = createLayoutEditor({
    getRoute: () => router.route,
    getPrinterId: () => printerManager.activePrinterId,
    read: (printerId) => {
      const s = settings.getPrinterSettings(printerId);
      return clone({
        dashboardLayout: s.dashboardLayout,
        dashboardLayoutCustomized: Boolean(s.dashboardLayoutCustomized),
        quickChips: s.quickChips,
        quickChipsCustomized: Boolean(s.quickChipsCustomized),
        quickChipsLayout: s.quickChipsLayout,
      });
    },
    write: (printerId, snapshot) => settings.restoreEditState(printerId, clone(snapshot)),
    leave: () => window.location.replace(window.location.hash.split('?')[0] || '#/'),
  });

  const notifications = createNotificationCenter(settings);

  const actions = createActionRegistry({
    createApi: (manifest, facade) => createPluginApi(ctx, manifest.id, manifest, facade),
    activePrinter: () => printerManager.activePrinterId,
    page: () => router.route.kind === 'plugin-page' ? router.route.pageId : null,
    applies: (owner, id) => printerManager.printers.some(p => p.id === id) && loader.pluginAppliesToPrinter(owner, id),
    report(api, id, printerId, error) {
      console.warn(`[actions] ${api.pluginId}:${id} failed`, error);
      // The guard agent already reports denials and timeouts with printer and guard details.
      if (error instanceof GuardError && error.rejection.code !== 'already_pending') return;
      api.notifications.push({ severity: 'error', text: i18n.t('settings.hotkeys.failed', { id }), printerId: printerId ?? undefined });
    },
  });

  const hotkeys = createHotkeyManager({
    registry, actions,
    getRoute: () => router.route,
    getModule: (pluginId) => loader.getModule(pluginId),
    getApi: (pluginId) => getPluginApi(ctx, pluginId),
    appliesToActivePrinter: (pluginId) =>
      loader.pluginAppliesToPrinter(pluginId, printerManager.activePrinterId ?? ''),
    isFleetOpen: () => ui.fleetOpen,
    getOverrides: () => settings.ui.hotkeyOverrides,
    isExtensionMounted: (pluginId) => extensions.isMounted(pluginId),
    hostHotkeys: createHostHotkeys({ router, printerManager, ui, registry, getRoute: () => router.route, editor, notifications }),
  });

  const fleetIndex = createFleetIndex();

  const extensions = createExtensionHost({
    registry, loader, settings, printerManager, i18n,
    getApi: (pluginId) => getPluginApi(ctx, pluginId),
  });

  const ctx: AppContext = {
    settings, printerManager, registry, ui, i18n, loader, router, actions, hotkeys, fleetIndex, editor, extensions, notifications,
  };
  loader.connectActions(actions);
  return ctx;
}

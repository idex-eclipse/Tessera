import type { PluginManifest } from '../../plugin-sdk/src/types';

export const consoleManifest: PluginManifest = {
  id: '@core/console',
  name: 'Console',
  version: '5.0.0',
  pluginApi: '1.3',
  setupActions: 'setupConsoleActions',
  actions: [{ id: 'open-console', titleKey: 'console.hotkeys.open', target: 'printer', handler: 'openConsole' }],
  entry: '/plugins/console/index.js',
  pages: [
    {
      id: 'console',
      titleKey: 'console.title',
      icon: 'terminal',
      element: 'mpu-console-page' 
    },
  ],
  widgets: [
    {
      type: 'console',
      provider: '@core/console',
      titleKey: 'console.title',
      icon: 'terminal',
      element: 'mpu-console-widget',
      headerElement: 'mpu-console-widget-header',
      defaultSize: { w: 6, h: 4 },
      minSize: { w: 4, h: 3 },
    },
  ],
  hotkeys: [
    // C - открыть страницу плагина с любой страницы
    { id: 'open-console', scope: 'global', keys: 'C', action: 'open-console', titleKey: 'console.hotkeys.open' },
    // Alt-комбинации работают и из поля ввода команды
    { id: 'focus-input', scope: 'plugin', keys: 'Alt+I', action: 'focus-input', allowInInputs: true, titleKey: 'console.hotkeys.focusInput' },
    { id: 'clear-log', scope: 'plugin', keys: 'Alt+C', action: 'clear-log', allowInInputs: true, titleKey: 'console.hotkeys.clear' },
    { id: 'refresh-log', scope: 'plugin', keys: 'Alt+R', action: 'refresh-log', allowInInputs: true, titleKey: 'console.hotkeys.refresh' },
    { id: 'toggle-autoscroll', scope: 'plugin', keys: 'Alt+S', action: 'toggle-autoscroll', allowInInputs: true, titleKey: 'console.hotkeys.autoscroll' },
    { id: 'toggle-reverse', scope: 'plugin', keys: 'Alt+O', action: 'toggle-reverse', allowInInputs: true, titleKey: 'console.hotkeys.reverse' },
    { id: 'toggle-filters', scope: 'plugin', keys: 'Alt+F', action: 'toggle-filters', allowInInputs: true, titleKey: 'console.hotkeys.filters' },
  ],
  // Extensions embed into the dashboard widget and the page. All points are version 1.
  // Note for extension authors: the console sends G-code, so replacing the widget body, the page or
  // the console panel also replaces the built-in command input; the replacement goes through guards itself.
  extensionPoints: [
    // the whole widget body (its header with the actions stays)
    { id: 'widget-console', kind: 'element', mode: 'replacement', version: 1, titleKey: 'console.ext.widget' },
    // the whole page content (both panels and the bottom panels)
    { id: 'page', kind: 'element', mode: 'replacement', version: 1, titleKey: 'console.ext.page' },
    // 'element', not 'panel': both panels draw their own card, a host panel shell would double the chrome.
    // 'alternative': the original console and the command list stay available next to a contribution.
    { id: 'panel-console', kind: 'element', mode: 'alternative', version: 1, titleKey: 'console.ext.panelConsole' },
    { id: 'panel-commands', kind: 'element', mode: 'alternative', version: 1, titleKey: 'console.ext.panelCommands' },
    // extra panels under both panels, across the whole page width
    { id: 'panels-bottom', kind: 'panel', mode: 'append', version: 1, titleKey: 'console.ext.panelsBottom' },
  ],
  locales: ['en', 'ru'],
  defaultSettings: {},
};

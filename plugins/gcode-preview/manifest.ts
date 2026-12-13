import type { PluginManifest } from '../../plugin-sdk/src/types';

export const gcodePreviewManifest: PluginManifest = {
  id: '@core/gcode-preview',
  name: 'G-code Preview',
  version: '5.0.0',
  pluginApi: '1.3',
  setupActions: 'setupPreviewActions',
  actions: [{ id: 'open-preview', titleKey: 'gcodePreview.hotkeys.open', target: 'printer', handler: 'openPreview' }],
  entry: '/plugins/gcode-preview/index.js',
  pages: [
    { id: 'gcode-preview', titleKey: 'gcodePreview.title', icon: 'cube', element: 'mpu-gcode-preview-page', },
  ],
  widgets: [
  {
    type: 'gcode-preview',
    provider: '@core/gcode-preview',
    titleKey: 'gcodePreview.title',
    icon: 'preview',
    element: 'mpu-gcode-preview-widget',
    headerElement: 'mpu-gcode-preview-header',
    defaultSize: { w: 6, h: 4 },
    minSize: { w: 4, h: 3 },
  },
],
  hotkeys: [
    // G: страница предпросмотра откуда угодно
    { id: 'open-preview', scope: 'global', keys: 'G', action: 'open-preview', titleKey: 'gcodePreview.hotkeys.open' },
    // Alt-комбинации — только на странице предпросмотра
    { id: 'layer-up', scope: 'plugin', keys: 'Alt+PageUp', action: 'layer-up', titleKey: 'gcodePreview.hotkeys.layerUp' },
    { id: 'layer-down', scope: 'plugin', keys: 'Alt+PageDown', action: 'layer-down', titleKey: 'gcodePreview.hotkeys.layerDown' },
    { id: 'layer-up-10', scope: 'plugin', keys: 'Alt+Shift+PageUp', action: 'layer-up-10', titleKey: 'gcodePreview.hotkeys.layerUp10' },
    { id: 'layer-down-10', scope: 'plugin', keys: 'Alt+Shift+PageDown', action: 'layer-down-10', titleKey: 'gcodePreview.hotkeys.layerDown10' },
    { id: 'layer-first', scope: 'plugin', keys: 'Alt+Home', action: 'layer-first', titleKey: 'gcodePreview.hotkeys.layerFirst' },
    { id: 'layer-last', scope: 'plugin', keys: 'Alt+End', action: 'layer-last', titleKey: 'gcodePreview.hotkeys.layerLast' },
    { id: 'toggle-travel', scope: 'plugin', keys: 'Alt+T', action: 'toggle-travel', titleKey: 'gcodePreview.hotkeys.travel' },
    { id: 'toggle-bounds', scope: 'plugin', keys: 'Alt+B', action: 'toggle-bounds', titleKey: 'gcodePreview.hotkeys.bounds' },
    { id: 'toggle-mode', scope: 'plugin', keys: 'Alt+M', action: 'toggle-mode', titleKey: 'gcodePreview.hotkeys.mode' },
    { id: 'toggle-follow', scope: 'plugin', keys: 'Alt+F', action: 'toggle-follow', titleKey: 'gcodePreview.hotkeys.follow' },
    { id: 'toggle-color', scope: 'plugin', keys: 'Alt+C', action: 'toggle-color', titleKey: 'gcodePreview.hotkeys.color' },
    { id: 'clear-preview', scope: 'plugin', keys: 'Alt+X', action: 'clear-preview', titleKey: 'gcodePreview.hotkeys.clear' },
    { id: 'reload-preview', scope: 'plugin', keys: 'Alt+R', action: 'reload-preview', titleKey: 'gcodePreview.hotkeys.reload' },
  ],
  // Extensions replace the whole widget body or the whole page. All points are version 1.
  // Nothing finer on purpose: the viewer is one canvas with its own controls, there is no part worth swapping.
  extensionPoints: [
    // the whole widget body (its header with the actions stays)
    { id: 'widget-preview', kind: 'element', mode: 'replacement', version: 1, titleKey: 'gcodePreview.ext.widget' },
    // the whole page content
    { id: 'page', kind: 'element', mode: 'replacement', version: 1, titleKey: 'gcodePreview.ext.page' },
  ],
  locales: ['en', 'ru'],
  defaultSettings: {},
};

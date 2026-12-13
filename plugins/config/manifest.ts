import type { PluginManifest } from '../../plugin-sdk/src/types';
import { fileTablePoints } from '../shared/file-table/extension-points';

export const configManifest: PluginManifest = {
  id: '@core/config',
  name: 'Config',
  version: '5.0.0',
  pluginApi: '1.3',
  setupActions: 'setupConfigActions',
  actions: [{ id: 'open-config', titleKey: 'config.hotkeys.open', target: 'printer', handler: 'openConfig' }],
  entry: '/plugins/config/index.js',
  pages: [
    { id: 'config', titleKey: 'config.title', icon: 'code', element: 'mpu-config-page' },
  ],
  overlays: [
    // Monitoring must survive page changes and reloads made while another page is active.
    { id: 'restart-notifications', element: 'mpu-config-restart-notifications' },
    // The editor owns buffers independently of either file table's page lifecycle.
    { id: 'editor', element: 'mpu-config-editor-overlay' },
  ],
  banners: [
    { id: 'editor', element: 'mpu-config-editor-banner' },
  ],
  collapsedBanners: [
    { id: 'editor-collapsed', banner: 'editor', element: 'mpu-config-editor-banner-collapsed' },
  ],
  guards: [
    {
      id: 'config-critical-files',
      match: [
        'server.files.delete_file',
        'server.files.delete_directory',
        'server.files.move',
        'server.files.copy',
      ],
      handler: 'guardCriticalConfig',
    },
  ],

  hotkeys: [
    // Keep the global entry point available from every page.
    { id: 'open-config', scope: 'global', keys: 'Shift+C', action: 'open-config', titleKey: 'config.hotkeys.open' },
    // Ctrl+F focuses the file search; Alt+L/D/C selects the right table's root.
    { id: 'find-file', scope: 'plugin', when: 'page-or-editor', keys: 'Ctrl+F', allowInInputs: true, action: 'find-file', titleKey: 'config.hotkeys.find' },
    // Editor-only bindings are checked before preventDefault so browser shortcuts still work with the modal closed.
    { id: 'editor-replace', scope: 'plugin', when: 'editor', keys: 'Mod+H', allowInInputs: true, action: 'editor-replace', titleKey: 'config.hotkeys.editorReplace' },
    { id: 'editor-save', scope: 'plugin', when: 'editor', keys: 'Mod+S', allowInInputs: true, action: 'editor-save', titleKey: 'config.hotkeys.editorSave' },
    { id: 'editor-help', scope: 'plugin', when: 'editor', keys: 'F1', allowInInputs: true, action: 'editor-help', titleKey: 'config.hotkeys.editorHelp' },
    { id: 'editor-close', scope: 'plugin', when: 'editor', keys: 'Escape', allowInInputs: true, action: 'editor-close', titleKey: 'config.hotkeys.editorClose' },
    { id: 'editor-peek', scope: 'plugin', when: 'editor', keys: 'Mod+P', allowInInputs: true, action: 'editor-peek', titleKey: 'config.hotkeys.editorPeek' },
    { id: 'editor-open-macro', scope: 'plugin', when: 'editor', keys: 'Mod+O', allowInInputs: true, action: 'editor-open-macro', titleKey: 'config.hotkeys.editorOpenMacro' },
    { id: 'tab-logs', scope: 'plugin', keys: 'Alt+L', action: 'tab-logs', titleKey: 'config.hotkeys.tabLogs' },
    { id: 'tab-docs', scope: 'plugin', keys: 'Alt+D', action: 'tab-docs', titleKey: 'config.hotkeys.tabDocs' },
    { id: 'tab-examples', scope: 'plugin', keys: 'Alt+C', action: 'tab-examples', titleKey: 'config.hotkeys.tabExamples' },
  ],

  // Extensions embed into the page, its two file tables and a bottom panel area. All points are version 1.
  // The tabs of the right table map to fixed Moonraker roots and are deliberately not extensible,
  // the rename/delete dialogs, and the critical-file guard above (guards are not inherited).
  extensionPoints: [
    // Config retains file writes and undo; the builder receives only a bounded buffer edit.
    { id: 'macro-builder', kind: 'action', mode: 'append', max: 1, version: 1, titleKey: 'config.ext.macroBuilder' },
    // the whole page content (both tables and the bottom panels)
    { id: 'page', kind: 'element', mode: 'replacement', version: 1, titleKey: 'config.ext.page' },
    // each table as a whole; the right one includes its tab strip
    { id: 'table-config', kind: 'element', mode: 'replacement', version: 1, titleKey: 'config.ext.tableConfig' },
    { id: 'table-other', kind: 'element', mode: 'replacement', version: 1, titleKey: 'config.ext.tableOther' },
    // extra panels at the very bottom of the page
    { id: 'panels-bottom', kind: 'panel', mode: 'append', version: 1, titleKey: 'config.ext.panelsBottom' },
    // file-actions, file-editor, file-viewer: the points of the shared FileTable
    ...fileTablePoints('config'),
  ],

  locales: ['en', 'ru'],
  defaultSettings: {},
};

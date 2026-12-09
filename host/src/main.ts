import 'drag-drop-touch';

import { mount } from 'svelte';

import { createAppContext } from './create-app-context';
import App from './App.svelte';

import { createHostI18n } from './core/host-i18n.svelte.ts';
import { createPluginLoader } from './core/plugin-loader.svelte.ts';
import { createPluginRegistry } from './core/plugin-registry.svelte.ts';
import { createPrinterManager } from './core/printer-manager.svelte.ts';
import { createRouter } from './core/router.svelte.ts';
import { createSettingsMirror } from './core/settings-remote.ts';
import { createSettingsStore } from './core/settings-store.svelte.ts';
import { createUiStore } from './core/ui-store.svelte.ts';
import { guardAgent } from './core/guard-agent';

import { registerCoreLocales } from './i18n/index.ts';

import { defineTesseraLoaderElement } from '../../plugins/shared/loader/tessera-loader-element';

import { widgetsCoreManifest } from '../../plugins/widgets-core/manifest';
import * as widgetsCoreModule from '../../plugins/widgets-core/index';
import { locales as widgetsCoreLocales } from '../../plugins/widgets-core/i18n';

import { consoleManifest } from '../../plugins/console/manifest';
import * as consoleModule from '../../plugins/console/index';
import { locales as consoleLocales } from '../../plugins/console/i18n';

import { jobsManifest } from '../../plugins/jobs/manifest';
import * as jobsModule from '../../plugins/jobs/index';
import { locales as jobsLocales } from '../../plugins/jobs/i18n';

import { gcodePreviewManifest } from '../../plugins/gcode-preview/manifest';
import * as gcodePreviewModule from '../../plugins/gcode-preview/index';
import { locales as gcodePreviewLocales } from '../../plugins/gcode-preview/i18n';

import { configManifest } from '../../plugins/config/manifest';
import * as configModule from '../../plugins/config/index';
import { locales as configLocales } from '../../plugins/config/i18n';

import { historyManifest } from '../../plugins/history/manifest';
import * as historyModule from '../../plugins/history/index';
import { locales as historyLocales } from '../../plugins/history/i18n';

import { systemManifest } from '../../plugins/system/manifest';
import * as systemModule from '../../plugins/system/index';
import { locales as systemLocales } from '../../plugins/system/i18n';

import { calibrationsManifest } from '../../plugins/calibrations/manifest';
import * as calibrationsModule from '../../plugins/calibrations/index';
import { locales as calibrationsLocales } from '../../plugins/calibrations/i18n';

/* import { dummyManifest } from '../../plugins/dummy/manifest';
import * as dummyModule from '../../plugins/dummy/index';
import { locales as dummyLocales } from '../../plugins/dummy/i18n'; **/

import './styles/global.css';

// Everything below needs the settings store, which needs the settings pulled from the Moonraker DB
// first. It is wrapped in a function (instead of a top-level `await`) because the production
// build targets ES2020 browsers, which do not support top-level await.
async function boot(): Promise<void> {
  // A dedicated dev origin keeps mock printer records away from ordinary development.
  // Seed before settings sync so neither proxy nor mirror ever contacts a real printer.
  if (import.meta.env.DEV && import.meta.env.MODE === 'mock') {
    const mockPrinters = [
      // The browser runner uses its own ports so it cannot take over a developer's mock session.
      { id: 'mock-ready', name: 'Mock Ready', url: import.meta.env.VITE_MOCK_READY_URL ?? 'http://127.0.0.1:17125' },
      { id: 'mock-error', name: 'Mock Klipper Error', url: import.meta.env.VITE_MOCK_ERROR_URL ?? 'http://127.0.0.1:17126' },
    ];
    window.localStorage.setItem('mpu:v2:printers', JSON.stringify(mockPrinters));
    const active = window.localStorage.getItem('mpu:v2:activePrinter');
    if (!mockPrinters.some((printer) => printer.id === active)) {
      window.localStorage.setItem('mpu:v2:activePrinter', 'mock-ready');
    }
  }
  // Settings are mirrored in the Moonraker DB (see settings-remote.ts). The pull has to
  // finish before the store is created because the store reads localStorage only once.
  const mirror = createSettingsMirror({ storage: window.localStorage });
  try {
    await mirror.pull();
  } catch (e) {
    console.warn('[main] Settings pull failed, using local settings:', e);
  }
  const settings = createSettingsStore({ storage: mirror.storage, createDefaultPrinter: true });

  // Applies settings that arrived from the Moonraker DB (changed in another browser).
  // The store re-reads its caches in place; only a changed plugin list needs a reload,
  // because already loaded plugins cannot be swapped at runtime. A pull never touches a
  // key with a pending local edit, so nothing the user just typed is lost.
  function applyPulled(r: { changed: boolean; keys: string[] }): void {
    if (!r.changed) return;
    if (r.keys.includes('mpu:v2:plugins') && !mirror.hasPending()) {
      location.reload();
      return;
    }
    settings.reloadFromStorage();
    if (r.keys.includes('mpu:v2:ui') || r.keys.includes('mpu:v2:custom-font')) ui.sync();
  }

  // Pick up changes when the window gets focus, and on every printer switch (the user
  // expects the other printer's settings to be current as soon as it is opened).
  window.addEventListener('focus', () => {
    void mirror.pullOnFocus().then(applyPulled);
  });
  settings.onActivePrinterChange(() => {
    void mirror.pullNow().then(applyPulled);
  });
  const printerManager = createPrinterManager(settings);
  const registry = createPluginRegistry(settings);
  const ui = createUiStore(settings);
  const i18n = createHostI18n(ui);
  const loader = createPluginLoader({
    settings,
    registry,
    i18n,
    guardAgent,
  });
  const router = createRouter({ settings, printerManager });

  const ctx = createAppContext({ settings, printerManager, registry, ui, i18n, loader, router });
  registerCoreLocales(i18n);

  //loader.registerCorePlugin(dummyManifest, dummyModule);
  loader.registerCorePlugin(widgetsCoreManifest, widgetsCoreModule);
  loader.registerCorePlugin(consoleManifest, consoleModule);
  loader.registerCorePlugin(jobsManifest, jobsModule);
  loader.registerCorePlugin(historyManifest, historyModule);
  loader.registerCorePlugin(gcodePreviewManifest, gcodePreviewModule);
  loader.registerCorePlugin(calibrationsManifest, calibrationsModule);
  loader.registerCorePlugin(configManifest, configModule);
  loader.registerCorePlugin(systemManifest, systemModule);

  function addPluginLocales(locales: Record<string, Record<string, unknown>>): void {
    for (const [locale, messages] of Object.entries(locales)) {
      i18n.addMessages(locale, messages as Record<string, any>);
    }
  }

  //addPluginLocales(dummyLocales);
  addPluginLocales(widgetsCoreLocales);
  addPluginLocales(consoleLocales);
  addPluginLocales(jobsLocales);
  addPluginLocales(gcodePreviewLocales);
  addPluginLocales(configLocales);
  addPluginLocales(historyLocales);
  addPluginLocales(calibrationsLocales);
  addPluginLocales(systemLocales);

  defineTesseraLoaderElement();

  /**
   * Плавно убирает стартовый экран. Приложение уже смонтировано под ним, поэтому
   * затухание просто открывает готовый интерфейс; после него экран удаляется из DOM
   * (его цикл анимации останавливается сам).
   */
  function dismissBoot(): void {
    const boot = document.querySelector<HTMLElement>('.boot');
    if (!boot) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      boot.remove();
      return;
    }
    // Два кадра, чтобы приложение успело отрисоваться до начала затухания.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        boot.addEventListener('transitionend', (e) => {
          if (e.target === boot) boot.remove();
        });
        // Страховка: transitionend не придёт, если переход не запустился.
        setTimeout(() => boot.remove(), 2000);
        boot.classList.add('boot-leaving');
      }),
    );
  }

  async function startup(): Promise<void> {
    // Стартовый экран из index.html (вращающийся тессеракт) лежит поверх страницы, пока грузятся плагины.
    const target = document.getElementById('app')!;

    try {
      await loader.loadEnabledPlugins();
    } catch (e) {
      console.error('[main] Failed to load enabled remote plugins:', e);
    }

    // Гарантирует, что плагины с постоянными поверхностями активны
    // до первого рендера. Для core это no-op (уже в бандле), для remote —
    // документация и точка расширения (если в будущем появится ленивая оценка).
    loader.eagerActivateSurfacePlugins();

    mount(App, {
      target,
      props: { ctx },
    });
    dismissBoot();
  }

  await startup();
}

void boot();

export default App;

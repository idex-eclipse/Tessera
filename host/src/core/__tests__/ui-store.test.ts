import { describe, expect, it, vi } from 'vitest';

import { createSettingsStore } from '../settings-store.svelte.ts';
import { createUiStore } from '../ui-store.svelte.ts';
import { MemoryStorage } from '../storage';

function createFakeDocument() {
  const attrs: Record<string, string> = {};
  const styles: Record<string, string> = {};

  return {
    attrs,
    styles,
    documentElement: {
      setAttribute(name: string, value: string): void {
        attrs[name] = value;
      },
      style: {
        setProperty(name: string, value: string): void { styles[name] = value; },
        removeProperty(name: string): string { const old = styles[name] ?? ''; delete styles[name]; return old; },
      },
    },
  };
}

function setup(options: Partial<Parameters<typeof createUiStore>[1]> = {}) {
  const storage = new MemoryStorage();
  const settings = createSettingsStore({ storage });
  const doc = createFakeDocument();

  const ui = createUiStore(settings, {
    applyDom: true,
    document: doc,
    ...options,
  });

  return { storage, settings, ui, doc };
}

describe('ui-store / initial state', () => {
  it('exposes defaults and applies initial DOM attributes', () => {
    const { ui, doc } = setup();

    expect(ui.theme).toBe('light');
    expect(ui.locale).toBe('en');
    expect(ui.dir).toBe('ltr');
    expect(ui.isDark).toBe(false);
    expect(ui.isRtl).toBe(false);
    expect(ui.sidebarCollapsed).toBe(false);
    expect(ui.sidebarWidth).toBe(280);

    expect(doc.attrs['data-theme']).toBe('light');
    expect(doc.attrs['dir']).toBe('ltr');
    expect(doc.attrs['data-locale']).toBe('en');
  });
});

describe('ui-store / theme', () => {
  it('keeps the public theme while applying a contrast attribute', () => {
    const { ui, doc } = setup();
    ui.setTheme('dark');
    ui.setHighContrast(true);
    ui.setFontScale(80);
    ui.setLetterSpacing(12);
    ui.setGlyphWidth(3);
    expect(ui.theme).toBe('dark');
    expect(ui.fontScale).toBe(80);
    expect(doc.attrs['data-contrast']).toBe('high');
    expect(doc.styles['--font-scale']).toBe('0.8');
    expect(doc.styles['--letter-spacing']).toBe('0.12em');
    expect(doc.styles['--glyph-width']).toBe('0.03em');
    expect(doc.attrs['data-glyph-width']).toBe('wide');
    expect(doc.styles['--accent']).toBeDefined();
    ui.setHighContrast(false);
    expect(doc.attrs['data-contrast']).toBe('normal');
    expect(doc.styles['--accent']).toBeUndefined();
  });
  it('sets theme, persists through settings and updates DOM', () => {
    const { ui, settings, doc } = setup();

    ui.setTheme('dark');

    expect(ui.theme).toBe('dark');
    expect(ui.isDark).toBe(true);
    expect(settings.ui.theme).toBe('dark');
    expect(doc.attrs['data-theme']).toBe('dark');
  });

  it('toggles theme', () => {
    const { ui } = setup();

    expect(ui.theme).toBe('light');

    ui.toggleTheme();
    expect(ui.theme).toBe('dark');

    ui.toggleTheme();
    expect(ui.theme).toBe('light');
  });
});

describe('ui-store / custom font', () => {
  it('drives both font tokens from the uploaded font and clears them on reset', async () => {
    const storage = new MemoryStorage();
    const settings = createSettingsStore({ storage });
    const doc = createFakeDocument();

    /**
     * applyFont() intentionally uses the global document / FontFace (it must
     * reach document.fonts), so stub both with fakes wired to the same
     * documentElement the store writes its CSS variables to.
     */
    const faces = new Set<unknown>();
    vi.stubGlobal('document', {
      ...doc,
      fonts: {
        add(face: unknown): void { faces.add(face); },
        delete(face: unknown): void { faces.delete(face); },
      },
    });
    vi.stubGlobal('FontFace', class {
      constructor(
        public name: string,
        public src: string,
      ) {}
      async load(): Promise<this> { return this; }
    });

    const ui = createUiStore(settings, { applyDom: true, document: doc });
    const dataUrl = 'data:font/woff2;base64,d09GMgABAAAA';

    await ui.setCustomFont({ name: 'Test Font', dataUrl });

    // The custom face leads both tokens so monospace contexts follow it too,
    // while fallback stacks keep glyphs missing from the uploaded font alive.
    expect(doc.styles['--font-family']).toBe(
      "'Tessera Custom', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
    );
    expect(doc.styles['--font-mono']).toBe(
      "'Tessera Custom', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    );

    await ui.setCustomFont(null);

    expect(doc.styles['--font-family']).toBeUndefined();
    expect(doc.styles['--font-mono']).toBeUndefined();

    vi.unstubAllGlobals();
  });
});

describe('ui-store / locale and direction', () => {
  it('sets locale with explicit direction', () => {
    const { ui, settings, doc } = setup();

    ui.setLocale('ru', 'ltr');

    expect(ui.locale).toBe('ru');
    expect(ui.dir).toBe('ltr');
    expect(settings.ui.locale).toBe('ru');
    expect(settings.ui.dir).toBe('ltr');

    expect(doc.attrs['data-locale']).toBe('ru');
    expect(doc.attrs['dir']).toBe('ltr');
  });

  it('infers RTL for known RTL locales', () => {
    const { ui } = setup();

    ui.setLocale('ar');
    expect(ui.dir).toBe('rtl');
    expect(ui.isRtl).toBe(true);

    ui.setLocale('ar-MA');
    expect(ui.dir).toBe('rtl');

    ui.setLocale('he');
    expect(ui.dir).toBe('rtl');

    ui.setLocale('fa');
    expect(ui.dir).toBe('rtl');

    ui.setLocale('ur');
    expect(ui.dir).toBe('rtl');

    ui.setLocale('en-US');
    expect(ui.dir).toBe('ltr');
    expect(ui.isRtl).toBe(false);
  });

  it('allows manual dir override', () => {
    const { ui, settings, doc } = setup();

    ui.setLocale('en');
    ui.setDir('rtl');

    expect(ui.dir).toBe('rtl');
    expect(settings.ui.dir).toBe('rtl');
    expect(doc.attrs['dir']).toBe('rtl');
  });
});

describe('ui-store / sidebar', () => {
  it('toggles sidebar and sets width', () => {
    const { ui, settings } = setup();

    expect(ui.sidebarCollapsed).toBe(false);

    ui.toggleSidebar();
    expect(ui.sidebarCollapsed).toBe(true);
    expect(settings.ui.sidebarCollapsed).toBe(true);

    ui.toggleSidebar(false);
    expect(ui.sidebarCollapsed).toBe(false);

    ui.setSidebarWidth(320);
    expect(ui.sidebarWidth).toBe(320);
    expect(settings.ui.sidebarWidth).toBe(320);
  });

  it('ignores invalid sidebar width via settings-store validation', () => {
    const { ui } = setup();

    ui.setSidebarWidth(Number.NaN);
    expect(ui.sidebarWidth).toBe(280);

    ui.setSidebarWidth(-10);
    expect(ui.sidebarWidth).toBe(280);

    ui.setSidebarWidth(300);
    expect(ui.sidebarWidth).toBe(300);
  });
});

describe('ui-store / sync', () => {
  it('re-applies DOM after direct settings mutation', () => {
    const { ui, settings, doc } = setup();

    settings.patchUi({
      theme: 'dark',
      locale: 'ru',
      dir: 'rtl',
    });

    expect(ui.theme).toBe('dark');
    expect(ui.locale).toBe('ru');
    expect(ui.dir).toBe('rtl');

    /**
     * DOM has not been synchronized yet because mutation bypassed ui-store.
     */
    expect(doc.attrs['data-theme']).toBe('light');
    expect(doc.attrs['data-locale']).toBe('en');
    expect(doc.attrs['dir']).toBe('ltr');

    ui.sync();

    expect(doc.attrs['data-theme']).toBe('dark');
    expect(doc.attrs['data-locale']).toBe('ru');
    expect(doc.attrs['dir']).toBe('rtl');
  });
});

describe('ui-store / environment safety', () => {
  it('does not throw when DOM is unavailable', () => {
    const storage = new MemoryStorage();
    const settings = createSettingsStore({ storage });

    const ui = createUiStore(settings, {
      applyDom: true,
      document: undefined,
    });

    expect(() => ui.setTheme('dark')).not.toThrow();
    expect(() => ui.setLocale('ru')).not.toThrow();
    expect(() => ui.toggleSidebar()).not.toThrow();

    expect(ui.theme).toBe('dark');
    expect(ui.locale).toBe('ru');
  });
});
function createFakeMatchMedia(initial: boolean) {
  let listener: ((event: { matches: boolean }) => void) | null = null;
  const mql = {
    matches: initial,
    addEventListener(_type: 'change', cb: (event: { matches: boolean }) => void): void {
      listener = cb;
    },
  };
  return {
    matchMedia: () => mql,
    set(matches: boolean): void {
      mql.matches = matches;
      listener?.({ matches });
    },
  };
}

describe('ui-store / narrow viewport', () => {
  it('follows the media query', () => {
    const mm = createFakeMatchMedia(true);
    const { ui } = setup({ matchMedia: mm.matchMedia });

    expect(ui.isNarrow).toBe(true);
    mm.set(false);
    expect(ui.isNarrow).toBe(false);
  });

  it('is not narrow without matchMedia', () => {
    const { ui } = setup();
    expect(ui.isNarrow).toBe(false);
  });

  it('opens one mobile panel at a time and toggles it', () => {
    const mm = createFakeMatchMedia(true);
    const { ui } = setup({ matchMedia: mm.matchMedia });

    ui.openMobilePanel('nav');
    expect(ui.mobilePanel).toBe('nav');

    ui.openMobilePanel('right');
    expect(ui.mobilePanel).toBe('right');

    ui.toggleMobilePanel('right');
    expect(ui.mobilePanel).toBeNull();
  });

  it('ignores open on wide viewport and closes the panel when widening', () => {
    const mm = createFakeMatchMedia(false);
    const { ui } = setup({ matchMedia: mm.matchMedia });

    ui.openMobilePanel('nav');
    expect(ui.mobilePanel).toBeNull();

    mm.set(true);
    ui.openMobilePanel('nav');
    expect(ui.mobilePanel).toBe('nav');

    mm.set(false);
    expect(ui.mobilePanel).toBeNull();
  });

  it('toggleSidebar / toggleRightPanel drive the overlay when narrow', () => {
    const mm = createFakeMatchMedia(true);
    const { ui, settings } = setup({ matchMedia: mm.matchMedia });

    ui.toggleRightPanel();
    expect(ui.mobilePanel).toBe('right');
    ui.toggleSidebar();
    expect(ui.mobilePanel).toBe('nav');
    ui.toggleSidebar();
    expect(ui.mobilePanel).toBeNull();

    ui.toggleRightPanel(false);
    expect(ui.mobilePanel).toBe('right');
    ui.toggleRightPanel(true);
    expect(ui.mobilePanel).toBeNull();

    expect(settings.ui.sidebarCollapsed).toBe(false);
    expect(settings.ui.rightPanelCollapsed).toBe(false);
  });

  it('toggleRightPanel keeps toggling the persisted state when wide', () => {
    const mm = createFakeMatchMedia(false);
    const { ui, settings } = setup({ matchMedia: mm.matchMedia });

    ui.toggleRightPanel();
    expect(settings.ui.rightPanelCollapsed).toBe(true);
    expect(ui.mobilePanel).toBeNull();
  });

  it('does not touch persisted sidebar / right-panel settings', () => {
    const mm = createFakeMatchMedia(true);
    const { ui, settings } = setup({ matchMedia: mm.matchMedia });
    const before = {
      collapsed: settings.ui.sidebarCollapsed,
      rightCollapsed: settings.ui.rightPanelCollapsed,
      rightWidth: settings.ui.rightPanelWidth,
    };

    ui.openMobilePanel('right');
    ui.closeMobilePanel();

    expect(settings.ui.sidebarCollapsed).toBe(before.collapsed);
    expect(settings.ui.rightPanelCollapsed).toBe(before.rightCollapsed);
    expect(settings.ui.rightPanelWidth).toBe(before.rightWidth);
  });
});

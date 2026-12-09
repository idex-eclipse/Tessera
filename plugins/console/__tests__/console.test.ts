import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../plugin-sdk/src/types';
import { createHostHotkeys } from '../../../host/src/core/host-hotkeys';
import { analyzeHotkeys } from '../../../host/src/core/hotkeys';
import { fakeHostHotkeyDeps } from '../../../host/src/core/__tests__/helpers/host-hotkey-deps';
import { calibrationsManifest } from '../../calibrations/manifest';
import { configManifest } from '../../config/manifest';
import { historyManifest } from '../../history/manifest';
import { jobsManifest } from '../../jobs/manifest';
import { systemManifest } from '../../system/manifest';
import {
  applyFilters,
  attach,
  clearLines,
  compileFilters,
  getLines,
  getPrefs,
  isPrinting,
  refreshNow,
  type ConsoleLine,
} from '../data/console-session.svelte';
import * as hotkeys from '../hotkeys';
import { en } from '../i18n/locales/en';
import { ru } from '../i18n/locales/ru';
import { consoleManifest } from '../manifest';
import { consoleUi } from '../state/page-ui-state.svelte';
import { breaksPrint, isPrintActive, scriptCommands } from '../lib/print-safety';

afterEach(() => {
  vi.unstubAllGlobals();
  consoleUi.focusInputSeq = 0;
  consoleUi.toggleFiltersSeq = 0;
  consoleUi.filtersOpen = false;
});

describe('print-safety', () => {
  it('extracts the first word of every real line, upper-cased', () => {
    expect(scriptCommands('g28\n; comment\n\n  m104 S200 ; x\n# note\nRESTART')).toEqual(['G28', 'M104', 'RESTART']);
  });

  it('flags RESTART / FIRMWARE_RESTART (any case, any line) and nothing else', () => {
    expect(breaksPrint('restart')).toBe(true);
    expect(breaksPrint('G28\nFIRMWARE_RESTART')).toBe(true);
    expect(breaksPrint('M112')).toBe(false); // аварийная остановка не задерживается
    expect(breaksPrint('RESTART_FAN S1')).toBe(false);
    expect(breaksPrint('; RESTART')).toBe(false);
    expect(breaksPrint('G1 X1')).toBe(false);
  });

  it('treats printing and paused as an active print', () => {
    expect(isPrintActive('printing')).toBe(true);
    expect(isPrintActive('paused')).toBe(true);
    for (const s of ['standby', 'complete', 'cancelled', 'error', undefined]) expect(isPrintActive(s)).toBe(false);
  });
});

describe('filters', () => {
  const line = (id: string, text: string): ConsoleLine => ({ id, kind: 'response', text, time: '' });

  it('hides matching lines and ignores invalid patterns', () => {
    const entries = compileFilters(['^\\s*(B|T\\d*):\\d', '(']);
    expect(entries[1]!.re).toBeNull();
    const out = applyFilters([line('1', 'ok'), line('2', 'B:60.0 /60.0 T0:200.0 /200.0')], entries);
    expect(out.map((l) => l.id)).toEqual(['1']);
  });
});

// ------------------------------------------------------------------
// Жизненный цикл сессии (fake PluginApi)
// ------------------------------------------------------------------

function fakeApi(ids: string[], store: (pid: string) => Promise<unknown>) {
  const subscribed: string[] = [];
  const unsubscribed: string[] = [];
  const stored: Array<{ pid: string; message: string; time: number; type: string }> = [];
  let printersCb: ((p: Array<{ id: string }>) => void) | null = null;
  let offPrinters = 0;
  let printStatsCb: ((d: unknown) => void) | null = null;
  const notifyCbs = new Map<string, (payload: unknown) => void>();

  const handle = (pid: string) => ({
    readyState: 'open',
    onConnectionStatusChange: () => () => {},
    onReady: () => () => {},
    onNotify: (method: string, cb: (payload: unknown) => void) => {
      if (method === 'notify_gcode_response') notifyCbs.set(pid, cb);
      return () => {
        unsubscribed.push(`${pid}:notify`);
      };
    },
    subscribe: (_o: unknown, cb: (d: unknown) => void) => {
      subscribed.push(pid);
      printStatsCb = cb;
      return () => {
        unsubscribed.push(`${pid}:sub`);
      };
    },
    request: async (method: string) => {
      if (method === 'server.gcode_store') return store(pid);
      if (method === 'printer.gcode.help') return {};
      return {};
    },
  });

  // Per-printer settings that mimic the real host: `settings.onChange` is bound to the printer
  // that was ACTIVE at subscribe time, while `settingsFor(id).onChange` follows that printer.
  const settingsData: Record<string, Record<string, unknown>> = {};
  const settingsListeners = new Map<string, Set<() => void>>();
  const emitSettings = (pid: string) => {
    for (const cb of Array.from(settingsListeners.get(pid) ?? [])) cb();
  };
  const settingsOf = (pid: string) => ({
    get: (key: string) => settingsData[pid]?.[key],
    set: (key: string, value: unknown) => {
      (settingsData[pid] ??= {})[key] = value;
      emitSettings(pid);
    },
    onChange: (cb: () => void) => {
      const set = settingsListeners.get(pid) ?? new Set<() => void>();
      set.add(cb);
      settingsListeners.set(pid, set);
      return () => set.delete(cb);
    },
  });
  const api = {
    printer: { id: ids[0] },
    printers: ids.map((id) => ({ id })),
    onPrintersChange: (cb: (p: Array<{ id: string }>) => void) => {
      printersCb = cb;
      return () => {
        offPrinters++;
      };
    },
    moonrakerFor: handle,
    settingsFor: settingsOf,
  } as unknown as PluginApi;

  return {
    api,
    subscribed,
    unsubscribed,
    stored,
    emitPrintState: (state: string) => printStatsCb?.({ print_stats: { state } }),
    offPrinters: () => offPrinters,
    /** Settings arriving from the Moonraker DB for one printer (not a write by the plugin). */
    remoteSettings(pid: string, key: string, value: unknown) {
      (settingsData[pid] ??= {})[key] = value;
      emitSettings(pid);
    },
    settingsListeners: () => Array.from(settingsListeners.values()).reduce((n, set) => n + set.size, 0),
    firePrinters: (p: Array<{ id: string }>) => printersCb?.(p),
    /** Simulates Moonraker pushing a gcode response notification for one printer. */
    fireGcodeResponse: (pid: string) => notifyCbs.get(pid)?.('ok'),
    /** Reads a raw stored setting, to assert what the plugin persisted. */
    setting: (pid: string, key: string) => settingsData[pid]?.[key],
  };
}

const entry = (message: string, time: number) => ({ message, time, type: 'response' });

describe('session lifecycle', () => {
  it('subscribes once for several consumers and tears down when the last one detaches', () => {
    const f = fakeApi(['p1', 'p2'], async () => ({ gcode_store: [] }));

    const a = attach(f.api);
    const b = attach(f.api);
    expect(f.subscribed).toEqual(['p1', 'p2']); // второй потребитель не плодит подписки

    a();
    expect(f.offPrinters()).toBe(0);
    a(); // повторный вызов того же detach безвреден
    expect(f.offPrinters()).toBe(0);

    b();
    expect(f.offPrinters()).toBe(1);
    expect(f.unsubscribed.filter((u) => u.endsWith(':sub')).sort()).toEqual(['p1:sub', 'p2:sub']);
  });

  it('re-reads prefs that arrive for a printer other than the one active at attach time', () => {
    // Regression: settings listeners must remain bound to each explicit printer so a DB pull
    // for a non-active printer still reaches that printer's console session.
    const f = fakeApi(['s1', 's2'], async () => ({ gcode_store: [] }));
    const off = attach(f.api);
    try {
      expect(getPrefs('s2').reverse).toBe(false);

      f.remoteSettings('s2', 'consolePrefs', { reverse: true, filters: ['x'] });
      expect(getPrefs('s2')).toMatchObject({ reverse: true, filters: ['x'] });
      expect(getPrefs('s1').reverse).toBe(false); // other printers are untouched
    } finally {
      off(); // the session is a module singleton: never leak it into the next test
    }
  });

  it('releases the settings subscriptions with the last consumer', () => {
    const f = fakeApi(['s3', 's4'], async () => ({ gcode_store: [] }));
    const off = attach(f.api);
    expect(f.settingsListeners()).toBeGreaterThan(0);
    off();
    expect(f.settingsListeners()).toBe(0);
  });

  it('tracks the print state used for the restart confirmation', async () => {
    const f = fakeApi(['p3'], async () => ({ gcode_store: [] }));
    const off = attach(f.api);
    expect(isPrinting('p3')).toBe(false);
    f.emitPrintState('printing');
    expect(isPrinting('p3')).toBe(true);
    f.emitPrintState('standby');
    expect(isPrinting('p3')).toBe(false);
    off();
  });

  it('keeps the loaded lines after detach and drops them when the printer disappears', async () => {
    const f = fakeApi(['p4'], async () => ({ gcode_store: [entry('ok', 1)] }));
    const off = attach(f.api);
    await vi.waitFor(() => expect(getLines('p4').map((l) => l.text)).toEqual(['ok']));
    off();
    expect(getLines('p4').map((l) => l.text)).toEqual(['ok']);

    const off2 = attach(f.api);
    f.firePrinters([]); // принтер удалён
    expect(getLines('p4')).toEqual([]);
    off2();
  });

  it('marks recognised response errors but never commands or unknown responses', async () => {
    const f = fakeApi(['p-hints'], async () => ({
      gcode_store: [
        entry('Move out of range: 250.000 0.000 0.000 [0.000]', 3),
        { message: 'Timer too close', time: 1, type: 'command' },
        entry('ordinary response', 2),
      ],
    }));
    const off = attach(f.api);
    try {
      await vi.waitFor(() => expect(getLines('p-hints')).toHaveLength(3));
      expect(getLines('p-hints').map((line) => [line.kind, line.klipperErrorHintId])).toEqual([
        ['sent', undefined],
        ['response', undefined],
        ['response', 'move-out-of-range'],
      ]);

      // Reversing is a presentation concern; filtering must preserve the hint metadata.
      const reversed = [...applyFilters(getLines('p-hints'), compileFilters([]))].reverse();
      expect(reversed[0]!.klipperErrorHintId).toBe('move-out-of-range');
    } finally {
      off();
    }
  });

  it('ignores a stale store response that arrives after Clear', async () => {
    let release: (v: unknown) => void = () => {};
    let first = true;
    const f = fakeApi(['p5'], () => {
      if (first) {
        first = false;
        return new Promise((r) => (release = r)); // «в полёте» при первичной загрузке
      }
      return Promise.resolve({ gcode_store: [] });
    });
    const off = attach(f.api);

    clearLines(f.api, 'p5');
    release({ gcode_store: [entry('stale', 1)] });
    await Promise.resolve();
    await Promise.resolve();
    expect(getLines('p5')).toEqual([]);

    // «Обновить» снимает паузу и подтягивает свежие данные
    refreshNow(f.api, 'p5');
    off();
  });

  it('keeps cleared lines hidden when new gcode responses arrive', async () => {
    // Regression: Clear used to be undone by the next notify_gcode_response, because the
    // unpause triggered a refetch of the whole gcode_store (old entries included).
    const entries = [entry('old one', 1), entry('old two', 2)];
    const f = fakeApi(['p8'], async () => ({ gcode_store: entries }));
    const off = attach(f.api);
    try {
      await vi.waitFor(() => expect(getLines('p8')).toHaveLength(2));

      clearLines(f.api, 'p8');
      expect(getLines('p8')).toEqual([]);
      expect(f.setting('p8', 'consoleClearedAt')).toBe(2); // persisted: survives a reload

      entries.push(entry('fresh', 3)); // Moonraker keeps the old entries server-side
      vi.useFakeTimers();
      f.fireGcodeResponse('p8');
      await vi.advanceTimersByTimeAsync(400); // scheduleRefresh debounce (300 ms)
      expect(getLines('p8').map((l) => l.text)).toEqual(['fresh']);
    } finally {
      vi.useRealTimers();
      off();
    }
  });

  it('applies a persisted clear cutoff after reload and restores history on Refresh', async () => {
    const entries = [entry('old', 1), entry('older', 2), entry('new', 3)];
    const f = fakeApi(['p9'], async () => ({ gcode_store: entries }));
    // As if Clear was pressed before the page reload: the cutoff comes back from settings.
    f.remoteSettings('p9', 'consoleClearedAt', 2);
    const off = attach(f.api);
    try {
      await vi.waitFor(() => expect(getLines('p9').map((l) => l.text)).toEqual(['new']));

      refreshNow(f.api, 'p9'); // resets the cutoff and restores the full store
      await vi.waitFor(() =>
        expect(getLines('p9').map((l) => l.text)).toEqual(['old', 'older', 'new']),
      );
      expect(f.setting('p9', 'consoleClearedAt')).toBeNull();
    } finally {
      off();
    }
  });

  it('defaults prefs for an unknown printer', () => {
    expect(getPrefs('nobody')).toMatchObject({ reverse: false, autoscroll: true, filtersEnabled: true, filters: [] });
  });
});

// ------------------------------------------------------------------
// Hotkeys
// ------------------------------------------------------------------

describe('hotkey handlers', () => {
  it('C opens the console page of the active printer', () => {
    const location = { hash: '' };
    vi.stubGlobal('location', location);
    hotkeys.hotkeyOpenConsole({ printer: { id: 'printer-1' } } as unknown as PluginApi);
    expect(location.hash).toBe('#/p/printer-1/console');
  });

  it('Alt+I and Alt+F raise their request counters', () => {
    hotkeys.hotkeyFocusInput();
    hotkeys.hotkeyToggleFilters();
    hotkeys.hotkeyToggleFilters();
    expect(consoleUi.focusInputSeq).toBe(1);
    expect(consoleUi.toggleFiltersSeq).toBe(2);
  });

  it('stay quiet while the filter menu is open (Alt+F itself still works)', () => {
    const sets: unknown[] = [];
    const api = {
      printer: { id: 'p6' },
      settingsFor: () => ({ get: () => undefined, set: (_k: string, v: unknown) => sets.push(v) }),
    } as unknown as PluginApi;

    consoleUi.filtersOpen = true;
    hotkeys.hotkeyFocusInput();
    hotkeys.hotkeyClear(api);
    hotkeys.hotkeyToggleAutoscroll(api);
    hotkeys.hotkeyToggleReverse(api);
    expect(consoleUi.focusInputSeq).toBe(0);
    expect(sets).toEqual([]);

    hotkeys.hotkeyToggleFilters();
    expect(consoleUi.toggleFiltersSeq).toBe(1);
  });

  it('Alt+S / Alt+O flip the stored prefs of the active printer', () => {
    const sets: Array<Record<string, unknown>> = [];
    const api = {
      printer: { id: 'p7' },
      settingsFor: () => ({ get: () => undefined, set: (_k: string, v: Record<string, unknown>) => sets.push(v) }),
    } as unknown as PluginApi;

    hotkeys.hotkeyToggleAutoscroll(api);
    expect(sets.at(-1)).toMatchObject({ autoscroll: false });
    hotkeys.hotkeyToggleReverse(api);
    expect(sets.at(-1)).toMatchObject({ reverse: true });
  });

  it('ignore a missing active printer', () => {
    const api = { printer: { id: '' } } as unknown as PluginApi;
    expect(() => {
      hotkeys.hotkeyClear(api);
      hotkeys.hotkeyRefresh(api);
      hotkeys.hotkeyToggleAutoscroll(api);
      hotkeys.hotkeyToggleReverse(api);
    }).not.toThrow();
  });
});

describe('manifest', () => {
  it('declares exported handlers, an existing page and titled hotkeys', () => {
    const exported = hotkeys as Record<string, unknown>;
    for (const h of consoleManifest.hotkeys ?? []) {
      expect(typeof exported[h.handler!]).toBe('function');
      expect(h.titleKey?.startsWith('console.hotkeys.')).toBe(true);
    }
    const open = consoleManifest.hotkeys?.find((h) => h.id === 'open-console');
    expect(open).toMatchObject({ scope: 'global', keys: 'C' });
    expect(consoleManifest.pages?.some((p) => p.id === 'console')).toBe(true);
  });

  it('does not conflict with the host or the other built-in plugins', () => {
    const asEntries = (m: typeof consoleManifest) =>
      (m.hotkeys ?? []).map((contribution) => ({ pluginId: m.id, contribution: { ...contribution } }));
    const host = createHostHotkeys({ ...fakeHostHotkeyDeps() }).map((h) => ({
      pluginId: '@host',
      contribution: { id: h.id, keys: h.keys, scope: 'global' as const, handler: h.id },
    }));

    const analysis = analyzeHotkeys([
      ...host,
      ...asEntries(consoleManifest),
      ...asEntries(configManifest),
      ...asEntries(jobsManifest),
      ...asEntries(historyManifest),
      ...asEntries(systemManifest),
      ...asEntries(calibrationsManifest),
    ]);
    expect(analysis.invalid).toEqual([]);
    expect(analysis.conflicts).toEqual([]);
  });
});

describe('locales', () => {
  const flat = (o: Record<string, unknown>, p = '', out: Record<string, unknown> = {}) => {
    for (const [k, v] of Object.entries(o)) {
      const key = p ? `${p}.${k}` : k;
      if (v && typeof v === 'object') flat(v as Record<string, unknown>, key, out);
      else out[key] = v;
    }
    return out;
  };

  it('en and ru define the same keys', () => {
    expect(Object.keys(flat(ru)).sort()).toEqual(Object.keys(flat(en)).sort());
  });

  it('define every hotkey title and the new UI strings', () => {
    const keys = flat(en);
    for (const h of consoleManifest.hotkeys ?? []) expect(keys[h.titleKey!]).toBeTruthy();
    for (const k of ['console.confirmRestart', 'console.help.SafetyTitle', 'console.help.SafetyText']) {
      expect(keys[k]).toBeTruthy();
      expect(flat(ru)[k]).toBeTruthy();
    }
  });
});

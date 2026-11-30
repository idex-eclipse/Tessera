import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryStorage } from '../storage';
import { createSettingsStore, SETTINGS_STORAGE_KEYS } from '../settings-store.svelte.ts';
import {
  createNotificationCenter,
  DEDUP_MS,
  HISTORY_CAP,
  LABEL_MAX,
  NOTIFICATION_ACTION_CAP,
  STACK_MS,
  TEXT_MAX,
  TOAST_CAP,
  type NotificationPush,
} from '../notification-center.svelte.ts';

function setup() {
  const storage = new MemoryStorage();
  const settings = createSettingsStore({ storage });
  const center = createNotificationCenter(settings);
  return { storage, settings, center };
}

const n = (text: string, extra: Partial<NotificationPush> = {}): NotificationPush => ({
  printerId: 'p1',
  pluginId: '@core/system',
  severity: 'error',
  text,
  ...extra,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('notification center / ignored patterns', () => {
  it('drops a notification matching a literal pattern', () => {
    const { center } = setup();
    center.setIgnoredPatterns(['TMC tmc2240 stepper_x1: ola']);
    center.push(n('TMC tmc2240 stepper_x1: ola'));
    center.push(n('TMC tmc2240 stepper_x1: olb'));
    expect(center.items.map((i) => i.text)).toEqual(['TMC tmc2240 stepper_x1: olb']);
  });

  it('matches case-insensitively and anywhere in the text', () => {
    const { center } = setup();
    center.setIgnoredPatterns(['tmc\\d+ stepper_\\w+: ol[ab]']);
    center.push(n('TMC tmc2209 stepper_z1: OLA'));
    center.push(n('TMC tmc2240 stepper_x: olb'));
    expect(center.items).toHaveLength(0);
  });

  it('survives an invalid regex without disabling the other patterns', () => {
    const { center } = setup();
    center.setIgnoredPatterns(['(', 'stepper_z']);
    center.push(n('TMC tmc2209 stepper_z: ola'));
    expect(center.items).toHaveLength(0);
  });

  it('filters every author alike, plugins and the host', () => {
    const { center } = setup();
    center.setIgnoredPatterns(['actionFailed']);
    center.push(n('system.errors.actionFailed'));
    center.push(n('actionFailed', { pluginId: '@host' }));
    expect(center.items).toHaveLength(0);
  });

  it('removes already-collected notifications when a pattern is added', () => {
    const { center } = setup();
    center.push(n('TMC tmc2240 stepper_x1: ola'));
    center.push(n('TMC tmc2240 stepper_y: olb'));
    expect(center.items).toHaveLength(2);

    center.setIgnoredPatterns(['stepper_x1: ola']);
    expect(center.items.map((i) => i.text)).toEqual(['TMC tmc2240 stepper_y: olb']);
  });

  it('ignoreText adds an exact, regex-escaped pattern once', () => {
    const { center } = setup();
    const text = 'TMC tmc2240 stepper_x1: ola (a+b)';
    center.push(n(text));
    center.ignoreText(text);
    center.ignoreText(text);

    expect(center.ignoredPatterns).toHaveLength(1);
    expect(center.items).toHaveLength(0);
    center.push(n(text));
    center.push(n(text + ' x'));
    expect(center.items.map((i) => i.text)).toEqual([text + ' x']);
  });

  it('keeps the patterns and the sound flag across reloads', () => {
    const { storage, center } = setup();
    center.setIgnoredPatterns(['a', 'b']);
    center.setSoundEnabled(true);

    const reloaded = createNotificationCenter(createSettingsStore({ storage }));
    expect(reloaded.ignoredPatterns).toEqual(['a', 'b']);
    expect(reloaded.soundEnabled).toBe(true);
  });

  it('falls back to defaults when the stored settings are malformed', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      SETTINGS_STORAGE_KEYS.ui,
      JSON.stringify({ notifications: { ignoredPatterns: [1, 2], soundEnabled: 'yes' } }),
    );
    const center = createNotificationCenter(createSettingsStore({ storage }));
    expect(center.ignoredPatterns).toEqual([]);
    expect(center.soundEnabled).toBe(false);
  });
});

describe('notification center / history', () => {
  it('stores the author, the label and trims them', () => {
    const { center } = setup();
    center.push(n('  hot  ', { label: '  TMC  ', pluginId: '@core/calibrations' }));
    expect(center.items[0]).toMatchObject({
      text: 'hot',
      label: 'TMC',
      pluginId: '@core/calibrations',
      printerId: 'p1',
      count: 1,
      seen: false,
      dismissed: false,
    });
  });

  it('drops empty text and unknown severities', () => {
    const { center } = setup();
    center.push(n('   '));
    center.push({ ...n('x'), severity: 'fatal' as never });
    expect(center.items).toHaveLength(0);
  });

  it('flattens newlines and truncates long text and labels', () => {
    const { center } = setup();
    center.push(n('a\nb\r\nc'));
    center.push(n('x'.repeat(TEXT_MAX + 50), { label: 'L'.repeat(LABEL_MAX + 10) }));
    const [long, flat] = center.items;
    expect(flat!.text).toBe('a b c');
    expect(long!.text).toHaveLength(TEXT_MAX);
    expect(long!.text.endsWith('…')).toBe(true);
    expect(long!.label).toHaveLength(LABEL_MAX);
  });

  it('copies at most two valid Custom Element actions and sanitizes string params', () => {
    const { center } = setup();
    const params = { hintId: 'timer-too-close', bad: 42 as unknown as string };
    center.push(n('shutdown', {
      actions: [
        { element: 'mpu-system-help', params },
        { element: 'notcustom' },
        { element: 'acme-retry' },
        { element: 'acme-third' },
      ],
    }));
    params.hintId = 'mutated';

    expect(NOTIFICATION_ACTION_CAP).toBe(2);
    expect(center.items[0]!.actions).toEqual([
      { element: 'mpu-system-help', params: { hintId: 'timer-too-close' } },
      { element: 'acme-retry' },
    ]);
  });

  it('accepts private Settings actions only from the host author', () => {
    const { center } = setup();
    const forged = { kind: 'host-settings', section: 'about' } as const;
    center.push(n('plugin', { actions: [forged as never] }));
    center.push(n('host', {
      pluginId: '@host',
      actions: [forged, { kind: 'host-settings', section: 'invalid' } as never],
    }));

    expect(center.items.find((item) => item.text === 'plugin')?.actions).toBeUndefined();
    expect(center.items.find((item) => item.text === 'host')?.actions).toEqual([forged]);
  });

  it('keeps notifications with different actions separate even within 100 ms', () => {
    const { center } = setup();
    center.push(n('same', { actions: [{ element: 'acme-one' }] }));
    center.push(n('same', { actions: [{ element: 'acme-two' }] }));
    expect(center.items).toHaveLength(2);
    expect(center.items.map((item) => item.actions?.[0])).toEqual([
      { element: 'acme-two' },
      { element: 'acme-one' },
    ]);
  });

  it('deduplicates the same event for 100 ms, then stacks its next accepted repeat', () => {
    const { center } = setup();
    center.push(n('Heater  stuck'));
    center.push(n('heater stuck'));
    expect(center.items).toHaveLength(1);
    expect(center.items[0]!.count).toBe(1);

    center.push(n('heater stuck', { pluginId: '@core/other' }));
    center.push(n('heater stuck', { printerId: 'p2' }));
    expect(center.items).toHaveLength(3);

    vi.advanceTimersByTime(DEDUP_MS + 1);
    center.push(n('heater stuck'));
    expect(center.items).toHaveLength(3);
    expect(center.items[0]).toMatchObject({ text: 'heater stuck', count: 2 });
    expect(center.unseenCount).toBe(3);
  });

  it('uses severity, label and sanitized actions in both deduplication and stacking', () => {
    const { center } = setup();
    const first = n('same', {
      label: ' First ',
      actions: [{ element: 'acme-retry', params: { a: '1', b: '2' } }],
    });
    center.push(first);
    center.push(n('same', { ...first, severity: 'critical' }));
    center.push(n('same', { ...first, label: 'Second' }));
    center.push(n('same', {
      ...first,
      actions: [{ element: 'acme-retry', params: { a: '1', b: '3' } }],
    }));
    expect(center.items).toHaveLength(4);

    // Parameter insertion order is not a different action descriptor.
    center.push(n('SAME', {
      ...first,
      text: 'SAME',
      label: 'First',
      actions: [{ element: 'acme-retry', params: { b: '2', a: '1' } }],
    }));
    expect(center.items).toHaveLength(4);
    vi.advanceTimersByTime(DEDUP_MS);
    center.push(n('SAME', {
      ...first,
      text: 'SAME',
      label: 'First',
      actions: [{ element: 'acme-retry', params: { b: '2', a: '1' } }],
    }));
    expect(center.items).toHaveLength(4);
    expect(center.items[0]).toMatchObject({ count: 2, label: 'First' });
  });

  it('extends the 60-second window from each accepted repeat and starts a new group at its boundary', () => {
    const { center } = setup();
    center.push(n('repeating'));
    const originalId = center.items[0]!.id;

    vi.advanceTimersByTime(STACK_MS - 1);
    center.push(n('repeating'));
    expect(center.items[0]).toMatchObject({ id: originalId, count: 2, time: Date.now() });

    vi.advanceTimersByTime(STACK_MS - 1);
    center.push(n('repeating'));
    expect(center.items[0]).toMatchObject({ id: originalId, count: 3 });

    vi.advanceTimersByTime(STACK_MS);
    center.push(n('repeating'));
    expect(center.items).toHaveLength(2);
    expect(center.items.map((item) => item.count)).toEqual([1, 3]);
  });

  it('does not extend a group for a repeat rejected by 100 ms deduplication', () => {
    const { center } = setup();
    center.push(n('repeat'));
    vi.advanceTimersByTime(STACK_MS - 50);
    center.push(n('repeat'));
    expect(center.items[0]!.count).toBe(2);

    vi.advanceTimersByTime(50);
    center.push(n('repeat'));
    expect(center.items[0]!.count).toBe(2);

    vi.advanceTimersByTime(STACK_MS - 50);
    center.push(n('repeat'));
    expect(center.items.map((item) => item.count)).toEqual([1, 2]);
  });

  it('moves a repeated group ahead of other notifications without consuming another slot', () => {
    const { center } = setup();
    center.push(n('first'));
    const firstId = center.items[0]!.id;
    vi.advanceTimersByTime(DEDUP_MS);
    center.push(n('second'));
    vi.advanceTimersByTime(DEDUP_MS);
    center.push(n('first'));

    expect(center.items.map((item) => item.text)).toEqual(['first', 'second']);
    expect(center.items[0]).toMatchObject({ id: firstId, count: 2 });
    expect(center.activeToasts).toHaveLength(2);
    expect(center.unseenCount).toBe(2);
  });

  it('revives a hidden or seen group but starts a new group after removal', () => {
    const { center } = setup();
    center.push(n('repeat'));
    const id = center.items[0]!.id;
    center.hideToast(id);
    vi.advanceTimersByTime(DEDUP_MS);
    center.push(n('repeat'));
    expect(center.items[0]).toMatchObject({ id, count: 2, seen: false, dismissed: false });
    expect(center.activeToasts).toHaveLength(1);
    expect(center.unseenCount).toBe(1);

    center.markSeen(id);
    vi.advanceTimersByTime(DEDUP_MS);
    center.push(n('repeat'));
    expect(center.items[0]).toMatchObject({ id, count: 3, seen: false });

    center.dismiss(id);
    vi.advanceTimersByTime(DEDUP_MS);
    center.push(n('repeat'));
    expect(center.items).toHaveLength(1);
    expect(center.items[0]).toMatchObject({ count: 1 });
    expect(center.items[0]!.id).not.toBe(id);
  });

  it('plays the critical sound on each accepted repeat', () => {
    const { center } = setup();
    const start = vi.fn();
    class AudioContextStub {
      currentTime = 0;
      destination = {};
      createOscillator() {
        return { type: '', frequency: { value: 0 }, connect: vi.fn(), start, stop: vi.fn() };
      }
      createGain() {
        return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() };
      }
    }
    vi.stubGlobal('window', { AudioContext: AudioContextStub });
    center.setSoundEnabled(true);
    center.push(n('alarm', { severity: 'critical' }));
    center.push(n('alarm', { severity: 'critical' }));
    vi.advanceTimersByTime(DEDUP_MS);
    center.push(n('alarm', { severity: 'critical' }));
    expect(start).toHaveBeenCalledTimes(2);
    expect(center.items[0]!.count).toBe(2);
  });

  it('keeps the newest HISTORY_CAP items, newest first', () => {
    const { center } = setup();
    for (let i = 0; i < HISTORY_CAP + 5; i++) center.push(n(`m${i}`));
    expect(center.items).toHaveLength(HISTORY_CAP);
    expect(center.items[0]!.text).toBe(`m${HISTORY_CAP + 4}`);
  });

  it('shows at most TOAST_CAP pending toasts and keeps hidden ones in history', () => {
    const { center } = setup();
    for (let i = 0; i < TOAST_CAP + 3; i++) center.push(n(`m${i}`));
    expect(center.activeToasts).toHaveLength(TOAST_CAP);

    const top = center.activeToasts[0]!;
    center.hideToast(top.id);
    expect(center.activeToasts.some((t) => t.id === top.id)).toBe(false);
    expect(center.items.find((t) => t.id === top.id)).toMatchObject({ dismissed: true, seen: true });

    center.hideAllToasts();
    expect(center.activeToasts).toHaveLength(0);
    expect(center.items).toHaveLength(TOAST_CAP + 3);
    expect(center.unseenCount).toBe(0);

    center.push(n('later'));
    expect(center.activeToasts.map((item) => item.text)).toEqual(['later']);
  });

  it('removes one history entry and its toast, then clears all entries', () => {
    const { center } = setup();
    center.push(n('a'));
    center.push(n('b'));
    center.push(n('c'));
    expect(center.unseenCount).toBe(3);

    center.markSeen(center.items[0]!.id);
    expect(center.unseenCount).toBe(2);
    expect(center.activeToasts).toHaveLength(3);

    const removed = center.items[1]!.id;
    center.dismiss(removed);
    expect(center.unseenCount).toBe(1);
    expect(center.items.some((item) => item.id === removed)).toBe(false);
    expect(center.activeToasts.some((item) => item.id === removed)).toBe(false);

    center.dismissAll();
    expect(center.unseenCount).toBe(0);
    expect(center.activeToasts).toHaveLength(0);
    expect(center.items).toHaveLength(0);
  });

  it('toggle and setOpen drive the panel state', () => {
    const { center } = setup();
    expect(center.open).toBe(false);
    center.toggle();
    expect(center.open).toBe(true);
    center.setOpen(false);
    expect(center.open).toBe(false);
  });
});

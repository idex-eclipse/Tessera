import { describe, expect, it, vi } from 'vitest';

import type { PluginApi } from '../../../../plugin-sdk/src/types';
import { createLedColorCommitter, executeLedsAction, invokeLedsAction } from '../actions';
import { fakeLedsActions } from './helpers/fake-actions';

const state = vi.hoisted(() => ({ command: vi.fn() }));
vi.mock('../data/use-leds.svelte.ts', () => ({ runLedCommand: (...args: unknown[]) => state.command(...args) }));

/** Fake Actions preserve the printer captured by a mounted LED view. */
function fixture() {
  let printerId = 'led-printer';
  const fake = fakeLedsActions(() => printerId);
  const api = { printer: { id: 'another-printer' }, actions: fake.actions } as unknown as PluginApi;
  const off = fake.setup(api);
  const element = document.createElement('button');
  document.body.append(element);
  return {
    api, fake, element,
    printer: () => printerId,
    changePrinter(id: string) { printerId = id; },
    dispose() { element.remove(); off(); },
  };
}

describe('LED Action registration and color commits', () => {
  it('registers printer commands and local controls for every LED surface', () => {
    const f = fixture();
    try {
      expect(f.fake.definitions.get('leds-toggle-power')?.target).toBe('printer');
      expect(f.fake.definitions.get('leds-set-color')?.target).toBe('printer');
      expect(f.fake.definitions.get('leds-hide-template')?.target).toBe('printer');
      expect(f.fake.definitions.get('leds-close-popover')?.target).toBe('view');
      expect(f.fake.definitions.get('leds-pick-chip')?.target).toBe('view');
      expect(f.fake.definitions.size).toBe(21);
    } finally { f.dispose(); }
    expect(f.fake.definitions.size).toBe(0);
  });

  it('passes the captured printer and string selection to the command core', async () => {
    const f = fixture();
    state.command.mockResolvedValue(undefined);
    try {
      const context = { printerId: 'led-printer', pageId: null, viewId: 'led-test-view',
        params: { ledId: 'neopixel case', indices: '[1]', color: '[1,0,0,0]' } };
      await executeLedsAction(f.api, context, new AbortController().signal, 'set-color');
      expect(state.command).toHaveBeenLastCalledWith(f.api, 'led-printer', 'set-color', context.params, expect.any(AbortSignal));
    } finally { f.dispose(); state.command.mockReset(); }
  });

  it('coalesces slider and picker updates to the latest color while busy', async () => {
    const f = fixture();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    state.command.mockImplementationOnce(() => pending).mockResolvedValue(undefined);
    const committer = createLedColorCommitter(f.api, () => f.element, () => 'led-printer');
    try {
      committer.commit({ ledId: 'led case', color: '[0.1,0,0,0]' });
      await vi.waitFor(() => expect(state.command).toHaveBeenCalledTimes(1));
      committer.commit({ ledId: 'led case', color: '[0.5,0,0,0]' });
      committer.commit({ ledId: 'led case', color: '[1,0,0,0]' });
      finish();
      await vi.waitFor(() => expect(state.command).toHaveBeenCalledTimes(2));
      expect(state.command.mock.calls.map(call => call[3].color)).toEqual(['[0.1,0,0,0]', '[1,0,0,0]']);
    } finally { committer.dispose(); f.dispose(); state.command.mockReset(); }
  });

  it('drops a delayed value when the originating surface changes printer', async () => {
    const f = fixture();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    state.command.mockImplementationOnce(() => pending).mockResolvedValue(undefined);
    const committer = createLedColorCommitter(f.api, () => f.element, f.printer);
    try {
      committer.commit({ ledId: 'led case', color: '[1,0,0,0]' });
      await vi.waitFor(() => expect(state.command).toHaveBeenCalledOnce());
      committer.commit({ ledId: 'led case', color: '[0,1,0,0]' });
      f.changePrinter('other-printer');
      finish();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(state.command).toHaveBeenCalledTimes(1);
    } finally { committer.dispose(); f.dispose(); state.command.mockReset(); }
  });

  it('retries the latest color after another LED view releases the printer action', async () => {
    const f = fixture();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    state.command.mockResolvedValue(undefined);
    const other = invokeLedsAction(f.api, f.element, 'leds-set-color', () => pending);
    const committer = createLedColorCommitter(f.api, () => f.element, f.printer);
    try {
      committer.commit({ ledId: 'led case', color: '[0,0,1,0]' });
      await Promise.resolve();
      expect(state.command).not.toHaveBeenCalled();
      finish();
      await other;
      await vi.waitFor(() => expect(state.command).toHaveBeenCalledOnce());
      expect(state.command.mock.calls[0]?.[3].color).toBe('[0,0,1,0]');
    } finally { committer.dispose(); f.dispose(); state.command.mockReset(); }
  });
});

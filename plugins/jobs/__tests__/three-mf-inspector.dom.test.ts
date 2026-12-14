import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { UiActionBridge } from '../../shared/action-controls';
import ThreeMFInspector from '../../shared/3mf-parser/3Mf-Inspector.svelte';
import type { ThreeMFHandle } from '../../shared/3mf-parser/types';

/** Use one printable plate to exercise the shared inspector's Jobs action route. */
function fixture(withBridge = true) {
  const calls: Array<{ id: string; params: Readonly<Record<string, string>> | undefined; target: string | undefined }> = [];
  const bridge: UiActionBridge = { invoke: async (_element, id, run, params, target) => {
    calls.push({ id, params, target });
    await run(null, new AbortController().signal);
  } };
  const handle: ThreeMFHandle = {
    inspection: {
      vendor: 'orca', hasGcode: true, filamentSlots: [], warnings: [],
      plates: [{ id: 2, name: 'Plate 2', gcodePath: 'plate_2.gcode', filamentSlots: [], objects: [] }],
    },
    extractBlob: async () => new Blob(), plateThumbnail: async () => null,
    plateGcode: async () => new Blob(), close: () => {},
  };
  const onClose = vi.fn();
  const onUpload = vi.fn(async () => {});
  const onUploadAndPrint = vi.fn(async () => {});
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(ThreeMFInspector, { target, props: {
    open: true, handle, canPrint: true, t: (key: string) => key,
    onClose, onUpload, onUploadAndPrint, actionBridge: withBridge ? bridge : undefined,
  } });
  flushSync();
  return { target, calls, onClose, onUpload, onUploadAndPrint,
    stop: () => { unmount(component); target.remove(); } };
}

afterEach(() => document.body.replaceChildren());

describe('Jobs 3MF inspector actions', () => {
  it('routes both plate commands with a stable plate ID', async () => {
    const view = fixture();
    try {
      const buttons = view.target.querySelectorAll<HTMLButtonElement>('.actions button');
      buttons[0]!.click();
      buttons[1]!.click();
      await Promise.resolve();
      expect(view.calls.slice(0, 2)).toEqual([
        { id: 'tmf-upload', params: { plateId: '2' }, target: 'printer' },
        { id: 'tmf-upload-print', params: { plateId: '2' }, target: 'printer' },
      ]);
      expect(view.onUpload).toHaveBeenCalledWith(2, expect.any(AbortSignal));
      expect(view.onUploadAndPrint).toHaveBeenCalledWith(2, expect.any(AbortSignal));
    } finally { view.stop(); }
  });

  it('routes Escape through the close action only for the topmost dialog', async () => {
    const view = fixture();
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await Promise.resolve();
      expect(view.calls.at(-1)?.id).toBe('tmf-close');
      expect(view.onClose).toHaveBeenCalledOnce();
    } finally { view.stop(); }
  });

  it('keeps the shared inspector usable for a consumer without an action bridge', () => {
    const view = fixture(false);
    try {
      view.target.querySelector<HTMLButtonElement>('.actions button')!.click();
      view.target.querySelector<HTMLButtonElement>('.icon-btn')!.click();
      expect(view.onUpload).toHaveBeenCalledWith(2, null);
      expect(view.onClose).toHaveBeenCalledOnce();
      expect(view.calls).toEqual([]);
    } finally { view.stop(); }
  });
});

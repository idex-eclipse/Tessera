import { describe, expect, it, vi } from 'vitest';

import type { ThreeMFHandle } from '../../shared/3mf-parser/types';
import { uploadThreeMFPlate } from '../../shared/3mf-parser/three-mf-upload';

/** A deferred step makes cancellation timing observable without a real printer. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/** The archive's other fields are irrelevant to plate dispatch. */
function handle(plateGcode: () => Promise<Blob>): ThreeMFHandle {
  return {
    inspection: { vendor: 'orca', hasGcode: true, plates: [], filamentSlots: [], warnings: [] },
    plateGcode,
    extractBlob: async () => new Blob(),
    plateThumbnail: async () => null,
    close: () => {},
  };
}

describe('3MF plate action', () => {
  it('does not upload when extraction finishes after cancellation', async () => {
    const extracted = deferred<Blob>();
    const controller = new AbortController();
    const ops = { upload: vi.fn(async () => {}), startPrint: vi.fn(async () => {}) };
    const pending = uploadThreeMFPlate(handle(() => extracted.promise), 2, true, ops, controller.signal);
    controller.abort();
    extracted.resolve(new Blob(['G1 X1']));
    expect(await pending).toBe(false);
    expect(ops.upload).not.toHaveBeenCalled();
    expect(ops.startPrint).not.toHaveBeenCalled();
  });

  it('does not start a print when cancellation arrives during upload', async () => {
    const uploaded = deferred<void>();
    const controller = new AbortController();
    const ops = { upload: vi.fn(() => uploaded.promise), startPrint: vi.fn(async () => {}) };
    const pending = uploadThreeMFPlate(handle(async () => new Blob(['G1 X1'])), 3, true, ops, controller.signal);
    await Promise.resolve();
    expect(ops.upload).toHaveBeenCalledWith('gcodes', '', expect.objectContaining({ name: 'orca_plate3.gcode' }));
    controller.abort();
    uploaded.resolve();
    expect(await pending).toBe(false);
    expect(ops.startPrint).not.toHaveBeenCalled();
  });

  it('starts the uploaded G-code for an uninterrupted print action', async () => {
    const ops = { upload: vi.fn(async () => {}), startPrint: vi.fn(async () => {}) };
    const onStart = vi.fn();
    expect(await uploadThreeMFPlate(handle(async () => new Blob(['G1 X1'])), 1, true, ops, undefined, onStart)).toBe(true);
    expect(onStart).toHaveBeenCalledOnce();
    expect(ops.startPrint).toHaveBeenCalledWith({ root: 'gcodes', path: 'orca_plate1.gcode', isDir: false });
  });
});

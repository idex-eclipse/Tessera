import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MoonrakerProxyHandle } from '../../../plugin-sdk/src/types';
import { uploadSystemGcode } from '../lib/upload-gcode';

/** A small XHR double exposes the HTTP boundary without a real printer or browser. */
class UploadRequest {
  static status = 200;
  static autoComplete = true;
  static latest: UploadRequest | null = null;
  status = UploadRequest.status;
  body: FormData | null = null;
  upload = { onprogress: null as ((event: ProgressEvent) => void) | null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open = vi.fn();
  setRequestHeader = vi.fn();

  constructor() { UploadRequest.latest = this; }
  send(body: FormData): void {
    this.body = body;
    if (UploadRequest.autoComplete) queueMicrotask(() => this.onload?.());
  }
  abort(): void { this.onabort?.(); }
}

function target(request = vi.fn(async () => {})): MoonrakerProxyHandle {
  return { httpBaseUrl: 'http://printer.example', authToken: 'token', request } as unknown as MoonrakerProxyHandle;
}

afterEach(() => {
  vi.unstubAllGlobals();
  UploadRequest.status = 200;
  UploadRequest.autoComplete = true;
  UploadRequest.latest = null;
});

describe('System guarded upload and print', () => {
  it('uploads without autostart before sending a guarded print request', async () => {
    vi.stubGlobal('XMLHttpRequest', UploadRequest);
    const request = vi.fn(async () => {});
    const file = new File(['G1 X1'], 'part.gcode');
    await uploadSystemGcode(target(request), file, true);
    expect(UploadRequest.latest?.body?.get('root')).toBe('gcodes');
    expect(UploadRequest.latest?.body?.get('print')).toBe('false');
    expect(UploadRequest.latest?.body?.get('file')).toMatchObject({ name: 'part.gcode' });
    expect(request).toHaveBeenCalledWith('printer.print.start', { filename: 'part.gcode' });
  });

  it('keeps an uploaded file when the print guard rejects', async () => {
    vi.stubGlobal('XMLHttpRequest', UploadRequest);
    const denied = new Error('guard denied');
    const request = vi.fn(async () => { throw denied; });
    const uploaded = vi.fn();
    await expect(uploadSystemGcode(target(request), new File([''], 'part.gcode'), true, null, undefined, uploaded))
      .rejects.toBe(denied);
    expect(uploaded).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
  });

  it('does not request print after a failed upload or cancellation', async () => {
    vi.stubGlobal('XMLHttpRequest', UploadRequest);
    UploadRequest.status = 500;
    const request = vi.fn(async () => {});
    await expect(uploadSystemGcode(target(request), new File([''], 'part.gcode'), true)).rejects.toThrow('upload_failed');
    expect(request).not.toHaveBeenCalled();
    UploadRequest.status = 200;
    const controller = new AbortController();
    await uploadSystemGcode(target(request), new File([''], 'part.gcode'), true, controller.signal,
      undefined, () => controller.abort());
    expect(request).not.toHaveBeenCalled();
  });

  it('uploads without printing when the print checkbox is off', async () => {
    vi.stubGlobal('XMLHttpRequest', UploadRequest);
    const request = vi.fn(async () => {});
    await uploadSystemGcode(target(request), new File([''], 'part.gcode'), false);
    expect(request).not.toHaveBeenCalled();
  });
});

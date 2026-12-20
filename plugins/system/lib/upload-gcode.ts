import type { MoonrakerProxyHandle } from '../../../plugin-sdk/src/types';

/**
 * Upload a G-code file without autostart, then dispatch a guarded print request if requested.
 * @param target Moonraker handle pinned to the originating printer.
 * @param file Selected G-code file.
 * @param print Whether printing was enabled when the action began.
 * @param signal Action cancellation; an in-flight HTTP upload is aborted when possible.
 * @param onProgress Reports an upload percentage when the browser supplies a total.
 * @param onUploaded Marks the failure stage after Moonraker accepted the file.
 */
export async function uploadSystemGcode(
  target: MoonrakerProxyHandle, file: File, print: boolean,
  signal?: AbortSignal | null,
  onProgress?: (percent: number) => void,
  onUploaded?: () => void,
): Promise<void> {
  if (signal?.aborted) return;
  const form = new FormData();
  form.append('root', 'gcodes');
  form.append('print', 'false');
  form.append('file', file, file.name);
  const xhr = new XMLHttpRequest();
  xhr.open('POST', `${target.httpBaseUrl}/server/files/upload`);
  if (target.authToken) xhr.setRequestHeader('Authorization', `Bearer ${target.authToken}`);
  xhr.upload.onprogress = event => {
    if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
  };
  const abort = () => xhr.abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error('upload_failed'));
      xhr.onerror = () => reject(new Error('upload_error'));
      xhr.onabort = () => reject(new Error('upload_aborted'));
      xhr.send(form);
    });
    onUploaded?.();
    if (print && !signal?.aborted) await target.request('printer.print.start', { filename: file.name });
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

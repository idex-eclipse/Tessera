import type { PluginApi } from '../../../plugin-sdk/src/types';

import { parseGcodeAsync } from '../lib/parse-client';
import type { ParsedGcode } from '../lib/parse-gcode';

export type GcodeEntry =
  | { status: 'loading' }
  | { status: 'ok'; parsed: ParsedGcode }
  | { status: 'error'; message: string };

/** Разобранные файлы тяжёлые (типизированные массивы по всем сегментам) — держим немного. */
const MAX_ENTRIES = 6;

let byFile = $state<Record<string, GcodeEntry>>({});
/** Порядок использования (последний — самый свежий) для вытеснения. */
const order: string[] = [];
// A reload needs the real pending task for Action API busy state and must supersede stale fetches.
const inFlight = new Map<string, Promise<void>>();

/** Ключ кэша: файл с одинаковым путём на разных принтерах — разные файлы. */
function keyOf(printerId: string, path: string): string {
  return `${printerId}\u0000${path}`;
}

function touch(k: string): void {
  const i = order.indexOf(k);
  if (i !== -1) order.splice(i, 1);
  order.push(k);
  while (order.length > MAX_ENTRIES) {
    const old = order.shift();
    if (old !== undefined) delete byFile[old];
  }
}

/** Loads and parses a file once per printer and path.
 * @param api Owner-scoped plugin API.
 * @param path Moonraker file path.
 * @param printerId Captured target printer, defaulting to the current printer.
 * @returns The pending load, so Reload can stay busy until parsing finishes.
 */
export function ensureParsed(api: PluginApi, path: string, printerId = api.printer.id): Promise<void> {
  if (!path) return Promise.resolve();
  const k = keyOf(printerId, path);
  if (order.includes(k)) {
    touch(k);
    return inFlight.get(k) ?? Promise.resolve();
  }
  touch(k);
  byFile[k] = { status: 'loading' };

  const handle = api.moonrakerFor(printerId);
  const token = handle.authToken;
  const url = `${handle.httpBaseUrl}/server/files/${path.split('/').map(encodeURIComponent).join('/')}`;

  let task!: Promise<void>;
  task = (async () => {
    try {
      const res = await fetch(url, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = await parseGcodeAsync(await res.text());
      // за время загрузки запись могла быть вытеснена или сброшена — не воскрешаем её
      if (order.includes(k) && inFlight.get(k) === task) byFile[k] = { status: 'ok', parsed };
    } catch (e) {
      if (order.includes(k) && inFlight.get(k) === task) byFile[k] = { status: 'error', message: e instanceof Error ? e.message : String(e) };
    }
  })();
  inFlight.set(k, task);
  void task.finally(() => { if (inFlight.get(k) === task) inFlight.delete(k); });
  return task;
}

/** Discards the cached file and starts a fresh load without accepting stale results.
 * @param api Owner-scoped plugin API.
 * @param path Moonraker file path.
 * @param printerId Captured target printer, defaulting to the current printer.
 * @returns The replacement load and parse task.
 */
export function reloadParsed(api: PluginApi, path: string, printerId = api.printer.id): Promise<void> {
  if (!path) return Promise.resolve();
  const k = keyOf(printerId, path);
  const i = order.indexOf(k);
  if (i !== -1) order.splice(i, 1);
  delete byFile[k];
  return ensureParsed(api, path, printerId);
}

export function getEntry(api: PluginApi, path: string): GcodeEntry | undefined {
  return path ? byFile[keyOf(api.printer.id, path)] : undefined;
}

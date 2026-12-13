import type { PluginApi } from '../../../plugin-sdk/src/types';

export type PreviewVariant = 'page' | 'widget';

let clearedMap = $state<Record<string, boolean>>({});

function key(api: PluginApi, variant: PreviewVariant): string {
  return `${api.printer.id}:${variant}`;
}

export function isCleared(api: PluginApi, variant: PreviewVariant): boolean {
  return clearedMap[key(api, variant)] ?? false;
}

export function unclear(api: PluginApi, variant: PreviewVariant): void {
  clearedMap[key(api, variant)] = false;
}

/** Clears one page or widget preview and replaces its URL without adding history.
 * @param api Owner-scoped plugin API.
 * @param variant Surface being cleared.
 * @param printerId Captured printer, defaulting to the current printer.
 */
export function clearPreview(api: PluginApi, variant: PreviewVariant, printerId = api.printer.id): void {
  clearedMap[`${printerId}:${variant}`] = true;

  const base = variant === 'page' ? `#/p/${encodeURIComponent(printerId)}/gcode-preview` : `#/p/${encodeURIComponent(printerId)}`;
  globalThis.location.replace(base); // без записи в историю
}

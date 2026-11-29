import type { FleetIndexEntry, FleetTag, PluginFleetApi } from '../../plugin-sdk/src/types.ts';

// Fleet stores one record per plugin and printer, so widget features must share that record.
const contributions = new Map<string, Map<symbol, FleetIndexEntry>>();

/**
 * Replaces or removes one Core Widgets source without erasing another source's Fleet data.
 * @param fleet The plugin-scoped Fleet API.
 * @param printerId The printer whose record is updated.
 * @param source A stable token owned by the mounted source.
 * @param entry The source's current data, or null to remove it.
 * @returns Nothing.
 */
export function setFleetContribution(
  fleet: PluginFleetApi,
  printerId: string,
  source: symbol,
  entry: FleetIndexEntry | null,
): void {
  let bySource = contributions.get(printerId);
  if (entry) {
    if (!bySource) {
      bySource = new Map();
      contributions.set(printerId, bySource);
    }
    bySource.set(source, entry);
  } else {
    if (!bySource?.delete(source)) return;
    if (bySource.size === 0) contributions.delete(printerId);
  }

  if (!bySource || bySource.size === 0) {
    fleet.retract(printerId);
    return;
  }

  const tags: FleetTag[] = [];
  const seen = new Set<string>();
  const searchText: string[] = [];
  for (const contribution of bySource.values()) {
    for (const tag of contribution.tags) {
      if (seen.has(tag.id)) continue;
      seen.add(tag.id);
      tags.push(tag);
    }
    if (contribution.searchText) searchText.push(contribution.searchText);
  }
  fleet.publish(printerId, { tags, searchText: searchText.join('\n') });
}

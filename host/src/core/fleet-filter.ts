import type { FleetIndexEntry, FleetTag } from '../../../plugin-sdk/src/types';

/**
 * Чистая логика поиска/фильтров fleet-режима. Хост не знает смысла тегов и
 * searchText — он только сопоставляет строки.
 */

export interface FleetFilterPrinter {
  id: string;
  name: string;
}

export interface FleetTagCount {
  tag: FleetTag;
  count: number;
}

/** Chooses whether every selected fleet tag or any selected tag must match. */
export type FleetFilterMode = 'or' | 'and';

/**
 * Matches a printer by name or published search text, then applies the selected
 * opaque tags with the requested mode and optional group negation. An empty tag
 * selection matches all tags, even when negation is enabled.
 * @param printer Printer identity supplied by the host.
 * @param entry Merged plugin index for this printer, or null when absent.
 * @param query User-entered search text.
 * @param activeTagIds Selected opaque tag identifiers.
 * @param mode Whether any or all selected tags must be present.
 * @param negated Whether to invert the result of the entire selected tag group.
 * @returns Whether the printer remains visible in fleet mode.
 */
export function matchPrinter(
  printer: FleetFilterPrinter,
  entry: FleetIndexEntry | null,
  query: string,
  activeTagIds: ReadonlySet<string>,
  mode: FleetFilterMode = 'or',
  negated = false,
): boolean {
  const q = query.trim().toLocaleLowerCase();
  if (q) {
    const inName = printer.name.toLocaleLowerCase().includes(q);
    const inText = (entry?.searchText ?? '').toLocaleLowerCase().includes(q);
    if (!inName && !inText) return false;
  }

  if (activeTagIds.size > 0) {
    // A missing index has no tags, so it belongs to a negated result.
    const present = new Set(entry?.tags.map((tag) => tag.id) ?? []);
    const matches = mode === 'and'
      ? [...activeTagIds].every((id) => present.has(id))
      : [...activeTagIds].some((id) => present.has(id));
    if (matches === negated) return false;
  }

  return true;
}

/**
 * Selects the localized explanation for the active tag-group operation.
 * @param mode Whether any or all selected tags must match.
 * @param negated Whether the entire tag-group result is inverted.
 * @returns Host localization key for the visible-printer rule.
 */
export function fleetFilterDescriptionKey(mode: FleetFilterMode, negated: boolean): string {
  if (negated) {
    return mode === 'and' ? 'fleet.filterDescriptionNotAll' : 'fleet.filterDescriptionNotAny';
  }
  return mode === 'and' ? 'fleet.filterDescriptionAll' : 'fleet.filterDescriptionAny';
}

/**
 * Объединение тегов всех принтеров со счётчиками (число принтеров с тегом).
 * Порядок: tag.order, затем id. Первое объявление тега задаёт его подпись/иконку.
 */
export function collectTags(
  entries: ReadonlyArray<FleetIndexEntry | null>,
): FleetTagCount[] {
  const byId = new Map<string, FleetTagCount>();
  for (const entry of entries) {
    if (!entry) continue;
    for (const tag of entry.tags) {
      const found = byId.get(tag.id);
      if (found) found.count++;
      else byId.set(tag.id, { tag, count: 1 });
    }
  }
  return [...byId.values()].sort(
    (a, b) =>
      (a.tag.order ?? 0) - (b.tag.order ?? 0) || a.tag.id.localeCompare(b.tag.id),
  );
}

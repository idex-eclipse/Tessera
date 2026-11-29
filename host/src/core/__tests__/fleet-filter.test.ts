import { describe, expect, it } from 'vitest';

import type { FleetIndexEntry, FleetTag } from '../../../../plugin-sdk/src/types';

import { collectTags, fleetFilterDescriptionKey, matchPrinter } from '../fleet-filter';

const PRINTING: FleetTag = { id: 'printing', labelKey: 'k.printing', order: 0 };
const IDLE: FleetTag = { id: 'idle', labelKey: 'k.idle', order: 1 };
const ERROR: FleetTag = { id: 'klippy-error', labelKey: 'k.error', order: 2 };

const printer = { id: 'a', name: 'Voron 2.4' };
const printing: FleetIndexEntry = { tags: [PRINTING], searchText: 'Benchy_0.2mm.gcode' };
const none = new Set<string>();

describe('matchPrinter', () => {
  it('matches everything when there is no query and no active tags', () => {
    expect(matchPrinter(printer, null, '', none)).toBe(true);
    expect(matchPrinter(printer, printing, '   ', none)).toBe(true);
  });

  it('matches the printer name, case-insensitively, without any index', () => {
    expect(matchPrinter(printer, null, 'voron', none)).toBe(true);
    expect(matchPrinter(printer, null, 'VORON 2', none)).toBe(true);
    expect(matchPrinter(printer, null, 'prusa', none)).toBe(false);
  });

  it('matches the printing file name from searchText', () => {
    expect(matchPrinter(printer, printing, 'benchy', none)).toBe(true);
    expect(matchPrinter(printer, printing, '0.2MM.gcode', none)).toBe(true);
    expect(matchPrinter(printer, printing, 'cube', none)).toBe(false);
  });

  it('active tags are OR-ed', () => {
    expect(matchPrinter(printer, printing, '', new Set(['idle', 'printing']))).toBe(true);
    expect(matchPrinter(printer, printing, '', new Set(['idle']))).toBe(false);
  });

  it('requires every selected tag in AND mode, including tags from another plugin', () => {
    const withAlert: FleetIndexEntry = {
      tags: [PRINTING, { id: 'obico-alert', labelKey: 'k.obico' }],
      searchText: 'Benchy_0.2mm.gcode',
    };
    const selected = new Set(['printing', 'obico-alert']);
    expect(matchPrinter(printer, withAlert, '', selected, 'and')).toBe(true);
    expect(matchPrinter(printer, printing, '', selected, 'and')).toBe(false);
    expect(matchPrinter(printer, printing, '', selected, 'or')).toBe(true);
    expect(matchPrinter(printer, withAlert, 'cube', selected, 'and')).toBe(false);
  });

  it('applies NOT to the whole selected group in all four logical combinations', () => {
    const selected = new Set(['printing', 'idle']);
    const entries: FleetIndexEntry[] = [
      { tags: [], searchText: '' },
      { tags: [PRINTING], searchText: '' },
      { tags: [IDLE], searchText: '' },
      { tags: [PRINTING, IDLE], searchText: '' },
    ];

    // The order covers neither tag, either individual tag, and both tags.
    expect(entries.map((entry) => matchPrinter(printer, entry, '', selected, 'or', false)))
      .toEqual([false, true, true, true]);
    expect(entries.map((entry) => matchPrinter(printer, entry, '', selected, 'and', false)))
      .toEqual([false, false, false, true]);
    expect(entries.map((entry) => matchPrinter(printer, entry, '', selected, 'or', true)))
      .toEqual([true, false, false, false]);
    expect(entries.map((entry) => matchPrinter(printer, entry, '', selected, 'and', true)))
      .toEqual([true, true, true, false]);
  });

  it('keeps search outside NOT and treats a missing index as having no tags', () => {
    const selected = new Set(['printing']);
    expect(matchPrinter(printer, null, 'voron', selected, 'or', true)).toBe(true);
    expect(matchPrinter(printer, null, 'prusa', selected, 'or', true)).toBe(false);
    expect(matchPrinter(printer, printing, 'voron', selected, 'or', true)).toBe(false);
    expect(matchPrinter(printer, printing, 'prusa', selected, 'or', true)).toBe(false);
  });

  it('leaves an empty tag selection neutral in both modes when NOT is enabled', () => {
    expect(matchPrinter(printer, null, '', none, 'or', true)).toBe(true);
    expect(matchPrinter(printer, printing, '', none, 'and', true)).toBe(true);
  });

  it('returns no result for mutually exclusive states in AND mode', () => {
    expect(matchPrinter(printer, printing, '', new Set(['printing', 'idle']), 'and')).toBe(false);
    expect(matchPrinter(printer, printing, '', new Set(), 'and')).toBe(true);
  });

  it('a printer without an index never passes a tag filter', () => {
    expect(matchPrinter(printer, null, '', new Set(['idle']))).toBe(false);
  });

  it('query and tags are AND-ed', () => {
    expect(matchPrinter(printer, printing, 'benchy', new Set(['printing']))).toBe(true);
    expect(matchPrinter(printer, printing, 'benchy', new Set(['idle']))).toBe(false);
    expect(matchPrinter(printer, printing, 'cube', new Set(['printing']))).toBe(false);
  });
});

describe('fleetFilterDescriptionKey', () => {
  it('uses a distinct explanation for each logical combination', () => {
    expect(fleetFilterDescriptionKey('or', false)).toBe('fleet.filterDescriptionAny');
    expect(fleetFilterDescriptionKey('and', false)).toBe('fleet.filterDescriptionAll');
    expect(fleetFilterDescriptionKey('or', true)).toBe('fleet.filterDescriptionNotAny');
    expect(fleetFilterDescriptionKey('and', true)).toBe('fleet.filterDescriptionNotAll');
  });
});

describe('collectTags', () => {
  it('counts printers per tag and sorts by order then id', () => {
    const result = collectTags([
      { tags: [IDLE], searchText: '' },
      { tags: [PRINTING], searchText: '' },
      { tags: [IDLE], searchText: '' },
      null,
      { tags: [ERROR], searchText: '' },
    ]);

    expect(result.map((r) => [r.tag.id, r.count])).toEqual([
      ['printing', 1],
      ['idle', 2],
      ['klippy-error', 1],
    ]);
  });

  it('is empty when nobody publishes', () => {
    expect(collectTags([null, null])).toEqual([]);
  });
});

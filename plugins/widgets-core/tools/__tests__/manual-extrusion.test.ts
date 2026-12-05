import { describe, expect, it } from 'vitest';

import { manualExtrusionGcode } from '../lib/manual-extrusion';

// Different values catch accidental reuse of the extrusion settings for manual retract.
const settings = {
  extrudeLength: 12,
  extrudeSpeed: 4,
  retractLength: 1.5,
  retractSpeed: 25,
};

describe('manualExtrusionGcode', () => {
  it('uses the extrusion settings for a forward move', () => {
    expect(manualExtrusionGcode(1, settings)).toBe('M83\nG1 E12 F240');
  });

  it('uses the independent retract settings for a backward move', () => {
    expect(manualExtrusionGcode(-1, settings)).toBe('M83\nG1 E-1.5 F1500');
  });
});

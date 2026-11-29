import { describe, expect, it } from 'vitest';

import type { PluginFleetApi } from '../../../plugin-sdk/src/types.ts';
import { createFleetIndex } from '../../../host/src/core/fleet-index.svelte.ts';
import { setFleetContribution } from '../fleet-contributions.ts';

describe('Core Widgets Fleet contributions', () => {
  it('preserves independent camera and filament tags for each printer', () => {
    const index = createFleetIndex();
    const fleet: PluginFleetApi = {
      publish: (printerId, entry) => index.publish('@core/widgets', printerId, entry),
      retract: (printerId) => index.retract('@core/widgets', printerId),
    };
    const camera = Symbol('camera');
    const filament = Symbol('filament');
    const disabled = { id: 'filament-sensor-disabled', labelKey: 'fleet.filament.sensorDisabled' };
    const missing = { id: 'filament-not-detected', labelKey: 'fleet.filament.notDetected' };
    const failed = { id: 'camera-stream-unavailable', labelKey: 'fleet.camera.streamUnavailable' };

    // Each update replaces the plugin record in the host, as production does.
    setFleetContribution(fleet, 'a', filament, { tags: [disabled, missing], searchText: '' });
    setFleetContribution(fleet, 'a', camera, { tags: [failed], searchText: '' });
    setFleetContribution(fleet, 'b', filament, { tags: [disabled], searchText: '' });
    expect(index.forPrinter('a')?.tags.map((tag) => tag.id)).toEqual([
      disabled.id, missing.id, failed.id,
    ]);
    expect(index.forPrinter('b')?.tags.map((tag) => tag.id)).toEqual([disabled.id]);

    setFleetContribution(fleet, 'a', filament, null);
    expect(index.forPrinter('a')?.tags.map((tag) => tag.id)).toEqual([failed.id]);
    setFleetContribution(fleet, 'a', filament, { tags: [disabled, missing], searchText: '' });
    setFleetContribution(fleet, 'a', camera, null);
    expect(index.forPrinter('a')?.tags.map((tag) => tag.id)).toEqual([disabled.id, missing.id]);
    setFleetContribution(fleet, 'a', filament, null);
    expect(index.forPrinter('a')).toBeNull();
    expect(index.forPrinter('b')?.tags.map((tag) => tag.id)).toEqual([disabled.id]);
    setFleetContribution(fleet, 'b', filament, null);
    expect(index.forPrinter('b')).toBeNull();
  });
});

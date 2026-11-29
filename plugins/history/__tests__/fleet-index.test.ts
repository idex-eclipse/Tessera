import { describe, expect, it } from 'vitest';
import { buildHistoryFleetIndex, HISTORY_FLEET_TAGS } from '../lib/fleet-index';

describe('History Fleet index', () => {
  it('uses the newest finished print after an active entry', () => {
    expect(buildHistoryFleetIndex([{ status: 'in_progress' }, { status: 'completed' }])).toEqual({
      tags: [HISTORY_FLEET_TAGS.successful], searchText: '',
    });
    expect(buildHistoryFleetIndex([{ status: 'paused' }, { status: 'cancelled' }])).toEqual({
      tags: [HISTORY_FLEET_TAGS.failed], searchText: '',
    });
  });

  it('groups errors, cancellations and interruptions with failed history statistics', () => {
    for (const status of ['error', 'cancelled', 'interrupted', 'klippy_shutdown', 'klippy_disconnect']) {
      expect(buildHistoryFleetIndex([{ status }])?.tags).toEqual([HISTORY_FLEET_TAGS.failed]);
    }
    expect(buildHistoryFleetIndex([{ status: 'complete' }])?.tags).toEqual([HISTORY_FLEET_TAGS.successful]);
  });

  it('publishes no outcome when all entries are active or the history is empty', () => {
    expect(buildHistoryFleetIndex([])).toBeNull();
    expect(buildHistoryFleetIndex([{ status: 'printing' }, { status: 'standby' }])).toBeNull();
    expect(buildHistoryFleetIndex([{ status: null }])).toBeNull();
  });
});

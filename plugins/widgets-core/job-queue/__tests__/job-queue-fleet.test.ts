import { describe, expect, it } from 'vitest';

import { jobQueueFleetTags } from '../data/job-queue-fleet.ts';
import type { QueuedJob } from '../data/use-job-queue.svelte.ts';

// The threshold counts waiting jobs, independently of Moonraker's queue state.
const jobs: QueuedJob[] = Array.from({ length: 4 }, (_, index) => ({
  job_id: `job-${index}`,
  filename: `part-${index}.gcode`,
  time_added: 0,
  time_in_queue: 0,
}));

// Compare stable tag IDs rather than labels, which are localized separately.
const ids = (count: number, state: 'ready' | 'paused') =>
  jobQueueFleetTags(true, true, jobs.slice(0, count), state).map((tag) => tag.id);

describe('Jobs Queue Fleet tags', () => {
  it('uses a strict more-than-three threshold', () => {
    expect(ids(0, 'ready')).toEqual([]);
    expect(ids(1, 'ready')).toEqual(['job-queue-nonempty']);
    expect(ids(3, 'ready')).toEqual(['job-queue-nonempty']);
    expect(ids(4, 'ready')).toEqual(['job-queue-nonempty', 'job-queue-over-three']);
  });

  it('reports pause even for an empty queue and combines independent conditions', () => {
    expect(ids(0, 'paused')).toEqual(['job-queue-paused']);
    expect(ids(4, 'paused')).toEqual([
      'job-queue-nonempty', 'job-queue-over-three', 'job-queue-paused',
    ]);
  });

  it('does not publish unconfirmed, unavailable, or unknown status', () => {
    expect(jobQueueFleetTags(false, true, jobs, 'paused')).toEqual([]);
    expect(jobQueueFleetTags(true, false, jobs, 'paused')).toEqual([]);
    expect(jobQueueFleetTags(true, true, jobs, 'unknown')).toEqual([]);
  });
});

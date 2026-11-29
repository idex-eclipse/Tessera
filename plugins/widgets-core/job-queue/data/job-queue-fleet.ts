import type { FleetTag } from '../../../../plugin-sdk/src/types.ts';
import type { QueuedJob, QueueState } from './use-job-queue.svelte.ts';

// Keep queue filters after the existing Core Widgets camera and filament filters.
const NON_EMPTY: FleetTag = {
  id: 'job-queue-nonempty', labelKey: 'fleet.jobQueue.nonEmpty', icon: 'rows', order: 33,
};
const MORE_THAN_THREE: FleetTag = {
  id: 'job-queue-over-three', labelKey: 'fleet.jobQueue.moreThanThree', icon: 'rows', order: 34,
};
const PAUSED: FleetTag = {
  id: 'job-queue-paused', labelKey: 'fleet.jobQueue.paused', icon: 'pause', order: 35,
};

/**
 * Derives printer-level Fleet tags from a confirmed Moonraker queue status.
 * @param fresh Whether the status belongs to the current connection.
 * @param available Whether the queue status request succeeded.
 * @param jobs Jobs still waiting in Moonraker's queue.
 * @param state Moonraker's queue state.
 * @returns All matching tags, or none when the queue status is unknown.
 */
export function jobQueueFleetTags(
  fresh: boolean,
  available: boolean,
  jobs: readonly QueuedJob[],
  state: QueueState,
): FleetTag[] {
  if (!fresh || !available || state === 'unknown') return [];
  return [
    ...(jobs.length > 0 ? [NON_EMPTY] : []),
    ...(jobs.length > 3 ? [MORE_THAN_THREE] : []),
    ...(state === 'paused' ? [PAUSED] : []),
  ];
}

import type { FleetIndexEntry, FleetTag } from '../../plugin-sdk/src/types';
import { isActiveHistoryStatus, isFailedHistoryStatus } from './lib/history-analysis';

/** History publishes the latest finished job's outcome without exposing job details to the host. */
export const HISTORY_FLEET_TAGS = {
  failed: { id: 'history-last-failed', labelKey: 'history.fleet.lastFailed', icon: 'warning', order: 20 },
  successful: { id: 'history-last-successful', labelKey: 'history.fleet.lastSuccessful', icon: 'print', order: 21 },
} as const satisfies Record<string, FleetTag>;

/**
 * Finds the newest terminal job in a descending Moonraker history page.
 * @param jobs A page ordered from newest to oldest, possibly starting with an active job.
 * @returns One opaque Fleet tag, or null when the page has no terminal job.
 */
export function buildHistoryFleetIndex(jobs: readonly { status?: unknown }[]): FleetIndexEntry | null {
  for (const job of jobs) {
    if (typeof job?.status !== 'string') continue;
    const status = job.status.trim().toLowerCase();
    if (!status || isActiveHistoryStatus(status)) continue;
    return {
      tags: [isFailedHistoryStatus(status) ? HISTORY_FLEET_TAGS.failed : HISTORY_FLEET_TAGS.successful],
      searchText: '',
    };
  }
  return null;
}

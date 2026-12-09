import type { FleetIndexEntry, FleetTag } from '../../../plugin-sdk/src/types';
import type { RestartAttempt } from '../../shared/file-table/config-restart-monitor';

/** Only the editor fields needed to project Fleet tags; pure lib code does not import state. */
interface ConfigFleetSession {
  tabs: ReadonlyArray<{ kind: 'text' | 'image'; readonly: boolean; content: string; saved: string }>;
  restartAttempt?: { files: readonly unknown[] };
}

/** Config publishes only actionable per-printer state, never file contents or paths. */
export const CONFIG_FLEET_TAGS = {
  unsaved: { id: 'config-unsaved', labelKey: 'config.fleet.unsaved', icon: 'edit', order: 10 },
  restart: { id: 'config-restart-needed', labelKey: 'config.fleet.restartNeeded', icon: 'refresh', order: 11 },
} as const satisfies Record<string, FleetTag>;

/**
 * Project the editor and Klipper restart state into opaque Fleet tags.
 * @param session In-memory editor buffers for one printer.
 * @param attempt Latest monitored Klipper restart attempt, if any.
 * @param restartNeeded Whether an ordinary config save awaits a confirmed restart.
 * @returns An empty entry when this printer has no Config filter state.
 */
export function buildConfigFleetIndex(
  session: ConfigFleetSession,
  attempt: RestartAttempt | null,
  restartNeeded: boolean,
): FleetIndexEntry {
  const unsaved = session.tabs.some((tab) => tab.kind === 'text' && !tab.readonly && tab.content !== tab.saved);
  const unresolvedAttempt = attempt !== null && attempt.phase !== 'ready';
  return {
    tags: [
      ...(unsaved ? [CONFIG_FLEET_TAGS.unsaved] : []),
      ...(restartNeeded || unresolvedAttempt || Boolean(session.restartAttempt?.files.length)
        ? [CONFIG_FLEET_TAGS.restart] : []),
    ],
    searchText: '',
  };
}

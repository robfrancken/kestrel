import type { ServerProcess } from '@suite/contracts';

// The Sessions view's filters and long-running highlights (WP 5.10 plan §2.9). The highlight thresholds are pgAdmin's
// defaults (the WP's C4 additions); they are constants, not settings.

export interface SessionFilters {
  hideIdle: boolean;
  hideBackground: boolean;
  /** The app's own sessions of this connection. */
  hideOwn: boolean;
  search: string;
}

export const NO_FILTERS: SessionFilters = {
  hideIdle: false,
  hideBackground: false,
  hideOwn: false,
  search: '',
};

/** From here a busy session's duration is a warning, then an alarm. */
export const LONG_WARNING_MS = 2000;
export const LONG_DANGER_MS = 5000;

const searched = (process: ServerProcess): (string | null)[] => [
  process.id,
  process.user,
  process.database,
  process.applicationName,
  process.clientAddress,
  process.query,
];

export function filterSessions(
  processes: readonly ServerProcess[],
  filters: SessionFilters,
): ServerProcess[] {
  const needle = filters.search.trim().toLowerCase();
  return processes.filter(
    (process) =>
      !(filters.hideIdle && process.state === 'idle') &&
      !(filters.hideBackground && process.background) &&
      !(filters.hideOwn && process.own) &&
      (needle === '' || searched(process).some((text) => text?.toLowerCase().includes(needle))),
  );
}

/** How long a busy or in-transaction session has been at it: an open transaction's idle time counts. */
export function longRunning(process: ServerProcess): 'none' | 'warning' | 'danger' {
  const busy =
    process.state === 'active' || process.state === 'waiting' || process.state === 'idleInTransaction';
  if (!busy || process.durationMs === null) return 'none';
  if (process.durationMs >= LONG_DANGER_MS) return 'danger';
  return process.durationMs >= LONG_WARNING_MS ? 'warning' : 'none';
}

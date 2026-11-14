import type { MonitorPendingUpdate, MonitorService, MonitorServiceState } from '@suite/contracts';
import type Database from 'better-sqlite3';

// Monitor applet design §4.4 and §4.12: the latest services with their state changes (90 days), pending updates with
// when each was first seen pending, and the latest of each fact a check reads (as JSON, checked by its reader).

const EVENTS_KEEP_MS = 90 * 86_400_000;

/** A service as stored: pinning lives in the Server's prefs. `downChecks`: checks in a row it wasn't running. */
export type StoredService = Omit<MonitorService, 'pinned'> & { downChecks: number };

export interface StateStore {
  /**
   * Replaces the services with a check's list, counting the checks each wasn't running, and records each change of
   * state. Returns the changes: `from` is null for a service seen for the first time.
   */
  writeServices(
    services: readonly Omit<MonitorService, 'pinned'>[],
    at: number,
  ): { id: string; from: MonitorServiceState | null; to: MonitorServiceState }[];
  services(): StoredService[];
  /** Replaces the pending updates, keeping when each package was first seen pending. */
  writeUpdates(
    pending: readonly Omit<MonitorPendingUpdate, 'firstSeenAt'>[],
    at: number,
  ): MonitorPendingUpdate[];
  pendingUpdates(): MonitorPendingUpdate[];
  setFact(key: string, value: unknown, at: number): void;
  fact(key: string): { value: unknown; at: number } | null;
  /** Removes state changes older than 90 days. */
  sweepState(now: number): void;
}

interface ServiceRow {
  id: string;
  kind: MonitorService['kind'];
  name: string;
  state: MonitorServiceState;
  since: string | null;
  restarts: number | null;
  memory_bytes: number | null;
  last_result: MonitorService['lastResult'];
  watched: number;
  log_source_ids: string;
  down_checks: number;
}

interface UpdateRow {
  name: string;
  from_version: string;
  to_version: string;
  security: number;
  origin: string;
  phased: number;
  first_seen: number;
}

/** Not running: counts toward serviceDown. `unknown` leaves the count as it was. */
const DOWN: ReadonlySet<MonitorServiceState> = new Set(['failed', 'stopped', 'restarting']);

const stringList = (json: string): string[] => {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
};

const serviceOf = (row: ServiceRow): StoredService => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  state: row.state,
  since: row.since,
  restarts: row.restarts,
  memoryBytes: row.memory_bytes,
  lastResult: row.last_result,
  watched: row.watched === 1,
  logSourceIds: stringList(row.log_source_ids),
  downChecks: row.down_checks,
});

const updateOf = (row: UpdateRow): MonitorPendingUpdate => ({
  name: row.name,
  from: row.from_version,
  to: row.to_version,
  security: row.security === 1,
  origin: row.origin,
  phased: row.phased === 1,
  firstSeenAt: new Date(row.first_seen).toISOString(),
});

export function createStateStore(db: Database.Database): StateStore {
  const services = db.prepare<[], ServiceRow>('SELECT * FROM services ORDER BY kind, name, id');
  const clearServices = db.prepare('DELETE FROM services');
  const putService = db.prepare(
    `INSERT INTO services (id, kind, name, state, since, restarts, memory_bytes, last_result, watched, log_source_ids,
       down_checks)
     VALUES (@id, @kind, @name, @state, @since, @restarts, @memoryBytes, @lastResult, @watched, @logSourceIds,
       @downChecks)`,
  );
  const event = db.prepare<[string, number, string]>(
    'INSERT INTO service_events (service_id, at, state) VALUES (?, ?, ?)',
  );
  const updates = db.prepare<[], UpdateRow>(
    'SELECT * FROM updates_pending ORDER BY security DESC, first_seen, name',
  );
  const clearUpdates = db.prepare('DELETE FROM updates_pending');
  const putUpdate = db.prepare(
    `INSERT INTO updates_pending (name, from_version, to_version, security, origin, phased, first_seen)
     VALUES (@name, @from, @to, @security, @origin, @phased, @firstSeen) ON CONFLICT (name) DO NOTHING`,
  );
  const putFact = db.prepare<[string, string, number]>(
    `INSERT INTO facts (key, value_json, at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, at = excluded.at`,
  );
  const getFact = db.prepare<[string], { value_json: string; at: number }>(
    'SELECT value_json, at FROM facts WHERE key = ?',
  );
  const sweepEvents = db.prepare<[number]>('DELETE FROM service_events WHERE at < ?');

  return {
    writeServices(list, at) {
      const before = new Map(services.all().map((row) => [row.id, row]));
      const changes: ReturnType<StateStore['writeServices']> = [];
      clearServices.run();
      for (const service of list) {
        const was = before.get(service.id);
        const downChecks =
          service.state === 'unknown'
            ? (was?.down_checks ?? 0)
            : DOWN.has(service.state)
              ? (was?.down_checks ?? 0) + 1
              : 0;
        putService.run({
          ...service,
          watched: service.watched ? 1 : 0,
          logSourceIds: JSON.stringify(service.logSourceIds),
          downChecks,
        });
        if (was?.state !== service.state) {
          event.run(service.id, at, service.state);
          changes.push({ id: service.id, from: was?.state ?? null, to: service.state });
        }
      }
      return changes;
    },
    services: () => services.all().map(serviceOf),
    writeUpdates(pending, at) {
      const firstSeen = new Map(updates.all().map((row) => [row.name, row.first_seen]));
      clearUpdates.run();
      for (const update of pending)
        putUpdate.run({
          ...update,
          security: update.security ? 1 : 0,
          phased: update.phased ? 1 : 0,
          firstSeen: firstSeen.get(update.name) ?? at,
        });
      return updates.all().map(updateOf);
    },
    pendingUpdates: () => updates.all().map(updateOf),
    setFact(key, value, at) {
      putFact.run(key, JSON.stringify(value), at);
    },
    fact(key) {
      const row = getFact.get(key);
      if (!row) return null;
      try {
        return { value: JSON.parse(row.value_json) as unknown, at: row.at };
      } catch {
        return null;
      }
    },
    sweepState(now) {
      sweepEvents.run(now - EVENTS_KEEP_MS);
    },
  };
}

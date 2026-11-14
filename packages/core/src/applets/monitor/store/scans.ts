import {
  MONITOR_SCANS_KEPT,
  MonitorScanSchema,
  type MonitorInventoryItem,
  type MonitorLocation,
  type MonitorPackageCheck,
  type MonitorScan,
  type MonitorScope,
} from '@suite/contracts';
import type Database from 'better-sqlite3';

// Monitor applet design §4.6, §4.12 and MON-21, MON-23 (WP 16.10): a target's scans (the last 30) and what the last
// one found installed. A Server's are in its monitor.db; a Project's in a file of their own (index.ts). A scan is
// stored as the contract's MonitorScan; an inventory row is a package where a file listed it. `checked_at` is when
// vulnerability data last matched the package (WP 16.11); a private one is never sent, so never matched.

export const SCANS_SCHEMA = `
CREATE TABLE IF NOT EXISTS scans (
  scan_id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  scan_json TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS scans_started ON scans (started_at);

CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY,
  ecosystem TEXT NOT NULL,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  scope TEXT NOT NULL,
  location_json TEXT NOT NULL,
  private INTEGER NOT NULL,
  checked_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS inventory_name ON inventory (name);
`;

/** An inventory row as a scan writes it. */
export interface NewInventoryItem {
  ecosystem: string;
  name: string;
  version: string;
  scope: MonitorScope;
  location: MonitorLocation;
  private: boolean;
}

export interface InventoryQuery {
  scope?: MonitorScope;
  /** Part of a name, case ignored. */
  query?: string;
  check?: MonitorPackageCheck;
  /** The last row of the page before. */
  after?: number;
  limit: number;
}

export interface ScansStore {
  /** Writes a scan as it is now, keeping the newest MONITOR_SCANS_KEPT. */
  putScan(scan: MonitorScan): void;
  scan(scanId: string): MonitorScan | null;
  /** Newest first. */
  scans(): MonitorScan[];
  /** Replaces the inventory with a scan's. */
  replaceInventory(items: readonly NewInventoryItem[]): void;
  /** A page of the inventory in the order the scan listed it; `after` for the next page, null on the last. */
  inventory(query: InventoryQuery): { items: MonitorInventoryItem[]; after: number | null };
  /** The inventory's public packages were asked about at `at` (WP 16.11): checked, private ones aside. */
  markChecked(at: number): void;
}

interface InventoryRow {
  id: number;
  ecosystem: string;
  name: string;
  version: string;
  scope: MonitorScope;
  location_json: string;
  private: number;
  checked_at: number | null;
}

/** A scan from its row: one that no longer fits the contract (a file from another version) is left out. */
function scanOf(json: string): MonitorScan | null {
  try {
    const parsed = MonitorScanSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const CHECK_WHERE: Record<MonitorPackageCheck, string> = {
  private: 'private = 1',
  checked: 'private = 0 AND checked_at IS NOT NULL',
  unchecked: 'private = 0 AND checked_at IS NULL',
};

export function createScansStore(db: Database.Database): ScansStore {
  const put = db.prepare<[string, number, string]>(
    'INSERT OR REPLACE INTO scans (scan_id, started_at, scan_json) VALUES (?, ?, ?)',
  );
  const prune = db.prepare<[number]>(
    'DELETE FROM scans WHERE scan_id NOT IN (SELECT scan_id FROM scans ORDER BY started_at DESC, scan_id DESC LIMIT ?)',
  );
  const one = db.prepare<[string], { scan_json: string }>('SELECT scan_json FROM scans WHERE scan_id = ?');
  const all = db.prepare<[], { scan_json: string }>(
    'SELECT scan_json FROM scans ORDER BY started_at DESC, scan_id DESC',
  );
  const clear = db.prepare('DELETE FROM inventory');
  const insert = db.prepare<[string, string, string, string, string, number]>(
    'INSERT INTO inventory (ecosystem, name, version, scope, location_json, private) VALUES (?, ?, ?, ?, ?, ?)',
  );
  return {
    putScan(scan) {
      db.transaction(() => {
        put.run(scan.scanId, Date.parse(scan.startedAt), JSON.stringify(scan));
        prune.run(MONITOR_SCANS_KEPT);
      })();
    },
    scan(scanId) {
      const row = one.get(scanId);
      return row ? scanOf(row.scan_json) : null;
    },
    scans: () => all.all().flatMap((row) => scanOf(row.scan_json) ?? []),
    replaceInventory(items) {
      db.transaction(() => {
        clear.run();
        for (const item of items)
          insert.run(
            item.ecosystem,
            item.name,
            item.version,
            item.scope,
            JSON.stringify(item.location),
            item.private ? 1 : 0,
          );
      })();
    },
    markChecked(at) {
      db.prepare<[number]>('UPDATE inventory SET checked_at = ? WHERE private = 0').run(at);
    },
    inventory({ scope, query, check, after, limit }) {
      const where = ['id > ?'];
      const params: (string | number)[] = [after ?? 0];
      if (scope !== undefined) {
        where.push('scope = ?');
        params.push(scope);
      }
      if (query !== undefined) {
        where.push("name LIKE ? ESCAPE '\\'");
        params.push(`%${query.replace(/[\\%_]/g, '\\$&')}%`);
      }
      if (check !== undefined) where.push(CHECK_WHERE[check]);
      const rows = db
        .prepare<(string | number)[], InventoryRow>(
          `SELECT * FROM inventory WHERE ${where.join(' AND ')} ORDER BY id LIMIT ?`,
        )
        .all(...params, limit + 1);
      const page = rows.slice(0, limit);
      return {
        items: page.map((row) => ({
          package: { ecosystem: row.ecosystem, name: row.name, version: row.version },
          scope: row.scope,
          location: JSON.parse(row.location_json) as MonitorLocation,
          check: row.private === 1 ? 'private' : row.checked_at === null ? 'unchecked' : 'checked',
          // The open findings of each package are counted with the findings (api.ts).
          findings: 0,
          checkedAt: row.checked_at === null ? null : new Date(row.checked_at).toISOString(),
        })),
        after: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
      };
    },
  };
}

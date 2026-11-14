import { MonitorVulnDetailSchema } from '@suite/contracts';
import type Database from 'better-sqlite3';

import type { StoredFinding } from './diff';

// Monitor applet design §4.12: a target's vulnerability findings and its local ignores, beside its scans and inventory:
// a watched Server's in its monitor.db, so Delete local data removes them with the rest, and a Project's in its
// scans.db (store/index.ts). A local ignore is by vulnerability and package, so it holds when the package moves to
// another vulnerable version. Rows are bound as parameters, and a finding is parsed again when read.

export const VULNS_DB_SCHEMA = `
CREATE TABLE IF NOT EXISTS vuln_findings (
  finding_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  fixed_at INTEGER,
  found TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS vuln_ignores (
  primary_id TEXT NOT NULL,
  package TEXT NOT NULL,
  reason TEXT NOT NULL,
  until_at TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (primary_id, package)
) STRICT, WITHOUT ROWID;
`;

/** An ignore on this computer: the vulnerability for one package, until a date or for good. */
export interface LocalIgnore {
  primaryId: string;
  package: string;
  reason: string;
  until: string | null;
  at: string;
}

export interface VulnsStore {
  vulnFindings(): StoredFinding[];
  replaceVulnFindings(findings: readonly StoredFinding[]): void;
  vulnIgnores(): LocalIgnore[];
  setVulnIgnore(ignore: LocalIgnore): void;
  removeVulnIgnore(primaryId: string, pkg: string): void;
}

const FoundSchema = MonitorVulnDetailSchema.omit({
  status: true,
  ignore: true,
  firstSeenAt: true,
  fixedAt: true,
});

export function createVulnsStore(db: Database.Database): VulnsStore {
  return {
    vulnFindings() {
      return db
        .prepare<[], { status: string; first_seen_at: number; fixed_at: number | null; found: string }>(
          'SELECT status, first_seen_at, fixed_at, found FROM vuln_findings',
        )
        .all()
        .flatMap((row) => {
          try {
            const found = FoundSchema.safeParse(JSON.parse(row.found));
            if (!found.success || (row.status !== 'open' && row.status !== 'fixed')) return [];
            const stored: StoredFinding = {
              found: found.data,
              status: row.status,
              firstSeenAt: row.first_seen_at,
              fixedAt: row.fixed_at,
            };
            return [stored];
          } catch {
            return [];
          }
        });
    },
    replaceVulnFindings(findings) {
      const insert = db.prepare(
        'INSERT INTO vuln_findings (finding_id, status, first_seen_at, fixed_at, found) VALUES (?, ?, ?, ?, ?)',
      );
      db.transaction(() => {
        db.prepare('DELETE FROM vuln_findings').run();
        for (const { found, status, firstSeenAt, fixedAt } of findings)
          insert.run(found.findingId, status, firstSeenAt, fixedAt, JSON.stringify(found));
      })();
    },
    vulnIgnores() {
      return db
        .prepare<
          [],
          { primary_id: string; package: string; reason: string; until_at: string | null; at: string }
        >('SELECT primary_id, package, reason, until_at, at FROM vuln_ignores')
        .all()
        .map((row) => ({
          primaryId: row.primary_id,
          package: row.package,
          reason: row.reason,
          until: row.until_at,
          at: row.at,
        }));
    },
    setVulnIgnore(ignore) {
      db.prepare(
        'INSERT INTO vuln_ignores (primary_id, package, reason, until_at, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (primary_id, package) DO UPDATE SET reason = excluded.reason, until_at = excluded.until_at, at = excluded.at',
      ).run(ignore.primaryId, ignore.package, ignore.reason, ignore.until, ignore.at);
    },
    removeVulnIgnore(primaryId, pkg) {
      db.prepare('DELETE FROM vuln_ignores WHERE primary_id = ? AND package = ?').run(primaryId, pkg);
    },
  };
}

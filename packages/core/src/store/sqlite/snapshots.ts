import type { AppStore, SnapshotRow } from '../types';
import type { RepoContext } from './context';

// Capture and snapshot design §11 (WP 13.19a): snapshot records (migration 021).

interface Row {
  id: string;
  kind: SnapshotRow['kind'];
  engine: string;
  connection_id: string;
  database: string;
  method: SnapshotRow['method'];
  file: string | null;
  server_name: string | null;
  label: string | null;
  origin: SnapshotRow['origin'];
  site_id: string | null;
  bytes: number | null;
  created_at: string;
}

const toSnapshot = (row: Row): SnapshotRow => ({
  id: row.id,
  kind: row.kind,
  engine: row.engine,
  connectionId: row.connection_id,
  database: row.database,
  method: row.method,
  file: row.file,
  serverName: row.server_name,
  label: row.label,
  origin: row.origin,
  siteId: row.site_id,
  bytes: row.bytes,
  createdAt: row.created_at,
});

export function createSnapshotsRepo({ db, open }: RepoContext): AppStore['snapshots'] {
  const columns =
    'id, kind, engine, connection_id, database, method, file, server_name, label, origin, site_id, bytes, created_at';
  const list = db.prepare<[], Row>(`SELECT ${columns} FROM snapshots ORDER BY id`);
  const get = db.prepare<[string], Row>(`SELECT ${columns} FROM snapshots WHERE id = ?`);
  const put = db.prepare(
    `INSERT OR REPLACE INTO snapshots (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const remove = db.prepare<[string]>('DELETE FROM snapshots WHERE id = ?');
  return {
    list() {
      open();
      return list.all().map(toSnapshot);
    },
    get(id) {
      open();
      const found = get.get(id);
      return found === undefined ? null : toSnapshot(found);
    },
    put(row) {
      open();
      put.run(
        row.id,
        row.kind,
        row.engine,
        row.connectionId,
        row.database,
        row.method,
        row.file,
        row.serverName,
        row.label,
        row.origin,
        row.siteId,
        row.bytes,
        row.createdAt,
      );
    },
    remove(id) {
      open();
      remove.run(id);
    },
  };
}

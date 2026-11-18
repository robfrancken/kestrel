import type { TrackedProcess, TrackedProcesses, TrackedProcessKind } from '../types';
import type { RepoContext } from './context';

interface Row {
  kind: string;
  owner: string;
  pid: number;
  program: string;
  started_at: string;
}

const fromRow = (row: Row): TrackedProcess => ({
  kind: row.kind as TrackedProcessKind,
  owner: row.owner,
  pid: row.pid,
  program: row.program,
  startedAt: row.started_at,
});

/** WP 5.19 plan §3.4.1: the children the core must not outlive, by owner and pid. */
export function createTrackedProcessesRepo({ db, open }: RepoContext): TrackedProcesses {
  const select = db.prepare<[], Row>('SELECT * FROM tracked_processes ORDER BY owner, pid');
  const upsert = db.prepare<[string, string, number, string, string]>(
    `INSERT INTO tracked_processes (kind, owner, pid, program, started_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (owner, pid) DO UPDATE SET kind = excluded.kind, program = excluded.program,
       started_at = excluded.started_at`,
  );
  const deleteOne = db.prepare<[string, number]>('DELETE FROM tracked_processes WHERE owner = ? AND pid = ?');
  const deleteAll = db.prepare('DELETE FROM tracked_processes');

  return {
    add(row) {
      open();
      upsert.run(row.kind, row.owner, row.pid, row.program, row.startedAt);
    },
    remove(owner, pid) {
      open();
      deleteOne.run(owner, pid);
    },
    list() {
      open();
      return select.all().map(fromRow);
    },
    clear() {
      open();
      deleteAll.run();
    },
  };
}

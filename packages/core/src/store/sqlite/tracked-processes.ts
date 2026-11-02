import type { AppStore, TrackedProcess } from '../types';
import type { RepoContext } from './context';

/** WP 5.1 PR 6 Step 6, WP 5.19 §3.4.1: child processes to check at the next start, by owner and pid. */
export function createTrackedProcessesRepo({ db, open }: RepoContext): AppStore['trackedProcesses'] {
  const upsert = db.prepare<[string, number, string, string]>(
    `INSERT INTO tracked_processes (owner, pid, program, started_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (owner, pid) DO UPDATE SET program = excluded.program, started_at = excluded.started_at`,
  );
  const remove = db.prepare<[string, number]>('DELETE FROM tracked_processes WHERE owner = ? AND pid = ?');
  const list = db.prepare<[], { owner: string; pid: number; program: string; started_at: string }>(
    'SELECT owner, pid, program, started_at FROM tracked_processes ORDER BY owner, pid',
  );
  const clear = db.prepare('DELETE FROM tracked_processes');

  return {
    add(row: TrackedProcess) {
      open();
      upsert.run(row.owner, row.pid, row.program, row.startedAt);
    },
    remove(owner, pid) {
      open();
      remove.run(owner, pid);
    },
    list() {
      open();
      return list.all().map((row) => ({
        owner: row.owner,
        pid: row.pid,
        program: row.program,
        startedAt: row.started_at,
      }));
    },
    clear() {
      open();
      clear.run();
    },
  };
}

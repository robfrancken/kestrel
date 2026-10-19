import type { AppStore } from '../types';
import type { RepoContext } from './context';

/** Database 1.x amendment 2 and ROB-121: approved programs (pre-connect invocations and others), by hash. Adding one already there keeps its first time. */
export function createProgramApprovalsRepo({ db, now, open }: RepoContext): AppStore['programApprovals'] {
  const find = db.prepare<[string], { found: number }>(
    'SELECT 1 AS found FROM program_approvals WHERE hash = ?',
  );
  const insert = db.prepare<[string, string]>(
    'INSERT INTO program_approvals (hash, approved_at) VALUES (?, ?) ON CONFLICT (hash) DO NOTHING',
  );

  return {
    has(hash) {
      open();
      return find.get(hash) !== undefined;
    },
    add(hash) {
      open();
      insert.run(hash, now());
    },
  };
}

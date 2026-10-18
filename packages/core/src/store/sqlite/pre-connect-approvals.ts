import type { AppStore } from '../types';
import type { RepoContext } from './context';

/** Database 1.x amendment 2: approved pre-connect invocations, by hash. Adding one already there keeps its first time. */
export function createPreConnectApprovalsRepo({
  db,
  now,
  open,
}: RepoContext): AppStore['preConnectApprovals'] {
  const find = db.prepare<[string], { found: number }>(
    'SELECT 1 AS found FROM pre_connect_approvals WHERE hash = ?',
  );
  const insert = db.prepare<[string, string]>(
    'INSERT INTO pre_connect_approvals (hash, approved_at) VALUES (?, ?) ON CONFLICT (hash) DO NOTHING',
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

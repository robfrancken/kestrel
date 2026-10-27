import { ServerAuditSchema } from '@suite/contracts';

import type { AppStore } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Deploy Phase 4 plan §3.3: each Server's last audit, one row per Server, replaced by the next; rows cascade with their
// Server. A row read back is checked against the contract's schema, so one an older app wrote differently reads as no
// audit, and the next audit replaces it.

export function createServerAuditsRepo({ db, open }: RepoContext): AppStore['serverAudits'] {
  const get = db.prepare<[string], { audit_json: string }>(
    'SELECT audit_json FROM server_audits WHERE server_id = ?',
  );
  const put = db.prepare<[string, string, string]>(
    `INSERT INTO server_audits (server_id, audited_at, audit_json) VALUES (?, ?, ?)
     ON CONFLICT (server_id) DO UPDATE SET audited_at = excluded.audited_at, audit_json = excluded.audit_json`,
  );

  return {
    get(serverId) {
      open();
      const row = get.get(serverId);
      if (!row) return null;
      const parsed = ServerAuditSchema.safeParse(fromJson(row.audit_json));
      return parsed.success ? parsed.data : null;
    },
    put(audit) {
      open();
      put.run(audit.serverId, audit.auditedAt, toJson(audit));
    },
  };
}

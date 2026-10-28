import { suiteError, type McpSource } from '@suite/contracts';

import type { AppStore, McpAccessRecord } from '../types';
import type { RepoContext } from './context';

// WP 5.18 (plan §3.1.3–§3.1.4): the MCP bridge's one-row state and each connection's access. Rows of access cascade
// with their connection.

interface AccessRow {
  connection_id: string;
  writes: number;
  confirmed_protected: number;
  updated_at: string;
}

const toAccess = (row: AccessRow): McpAccessRecord => ({
  connectionId: row.connection_id,
  writes: row.writes === 1,
  confirmedProtected: row.confirmed_protected === 1,
  updatedAt: row.updated_at,
});

export function createMcpRepo({ db, now, open }: RepoContext): AppStore['mcp'] {
  const state = db.prepare<[], { enabled: number; findings: number; requests: number; deploys: number }>(
    'SELECT enabled, findings, requests, deploys FROM mcp_state WHERE id = 1',
  );
  const setEnabled = db.prepare<[number]>('UPDATE mcp_state SET enabled = ? WHERE id = 1');
  const setSource = {
    findings: db.prepare<[number]>('UPDATE mcp_state SET findings = ? WHERE id = 1'),
    requests: db.prepare<[number]>('UPDATE mcp_state SET requests = ? WHERE id = 1'),
    deploys: db.prepare<[number]>('UPDATE mcp_state SET deploys = ? WHERE id = 1'),
  } satisfies Record<McpSource, unknown>;
  const list = db.prepare<[], AccessRow>('SELECT * FROM mcp_access ORDER BY connection_id');
  const get = db.prepare<[string], AccessRow>('SELECT * FROM mcp_access WHERE connection_id = ?');
  const upsert = db.prepare<[string, number, number, string, string]>(
    `INSERT INTO mcp_access (connection_id, writes, confirmed_protected, updated_at)
     SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM connections WHERE id = ?)
     ON CONFLICT (connection_id) DO UPDATE SET writes = excluded.writes,
       confirmed_protected = excluded.confirmed_protected, updated_at = excluded.updated_at`,
  );
  const remove = db.prepare<[string]>('DELETE FROM mcp_access WHERE connection_id = ?');

  return {
    state() {
      open();
      const row = state.get();
      return {
        enabled: row?.enabled === 1,
        sources: {
          findings: row?.findings === 1,
          requests: row?.requests === 1,
          deploys: row?.deploys === 1,
        },
      };
    },
    setEnabled(enabled) {
      open();
      setEnabled.run(enabled ? 1 : 0);
    },
    setSource(source, enabled) {
      open();
      setSource[source].run(enabled ? 1 : 0);
    },
    access() {
      open();
      return list.all().map(toAccess);
    },
    accessFor(connectionId) {
      open();
      const row = get.get(connectionId);
      return row ? toAccess(row) : null;
    },
    setAccess({ connectionId, writes, confirmedProtected }) {
      open();
      const at = now();
      const { changes } = upsert.run(
        connectionId,
        writes ? 1 : 0,
        confirmedProtected ? 1 : 0,
        at,
        connectionId,
      );
      if (changes === 0) throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
      return { connectionId, writes, confirmedProtected, updatedAt: at };
    },
    removeAccess(connectionId) {
      open();
      remove.run(connectionId);
    },
  };
}

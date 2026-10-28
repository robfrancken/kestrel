import type { ServerAudit, ServerDraft } from '@suite/contracts';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { MIGRATIONS } from '#core/store/sqlite/migrate';
import { STORES, useStore } from '../../store/fixtures';

// Deploy Phase 4 plan §3.3 (DEPLOY-40): each Server's last audit, in both stores. One row per Server, replaced by the
// next audit and gone with its Server. It keeps the findings, ports and names the contract shapes, never the Server's
// output.

const draft: ServerDraft = {
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
};

const auditOf = (serverId: string, auditedAt = '2026-10-28T10:00:00.000Z'): ServerAudit => ({
  serverId,
  auditedAt,
  partial: false,
  needsSudo: [],
  findings: [
    { id: 'passwordLogin', severity: 'high', subject: null, fix: 'ssh' },
    { id: 'openPort', severity: 'high', subject: '0.0.0.0:3306/tcp', fix: 'firewall' },
  ],
  ports: [{ protocol: 'tcp', address: '0.0.0.0', port: 3306, process: 'mysqld', public: true }],
  sudoUsers: [{ name: 'deploy', unprompted: true }],
  securityUpdates: 3,
});

describe.each(STORES)('%s store: server audits', (_name, make) => {
  const f = useStore(make);

  it('keeps one audit per Server, the newest', () => {
    const server = f.store.servers.insert(draft);
    const other = f.store.servers.insert({ ...draft, name: 'web-2', host: 'web-2.example.com' });
    expect(f.store.serverAudits.get(server.id)).toBeNull();
    f.store.serverAudits.put(auditOf(server.id));
    f.store.serverAudits.put(auditOf(other.id));
    const newer = {
      ...auditOf(server.id, '2026-10-28T11:00:00.000Z'),
      partial: true,
      needsSudo: ['sshd' as const],
    };
    f.store.serverAudits.put(newer);
    expect(f.store.serverAudits.get(server.id)).toEqual(newer);
    expect(f.store.serverAudits.get(other.id)).toEqual(auditOf(other.id));
  });

  it('goes with its Server, and needs one', () => {
    const server = f.store.servers.insert(draft);
    f.store.serverAudits.put(auditOf(server.id));
    f.store.servers.remove(server.id);
    expect(f.store.serverAudits.get(server.id)).toBeNull();
    expect(() => f.store.serverAudits.put(auditOf('no-such-server'))).toThrow();
  });
});

describe('the server_audits table', () => {
  const sql = MIGRATIONS.find((migration) => migration.name.includes('server-audits'));

  it('is migration 27, one row per Server that cascades with it', () => {
    expect(sql?.version).toBe(27);
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    for (const migration of MIGRATIONS) db.exec(migration.sql);
    const columns = db.prepare<[], { name: string; pk: number }>('PRAGMA table_info(server_audits)').all();
    expect(columns.map((column) => column.name)).toEqual(['server_id', 'audited_at', 'audit_json']);
    expect(columns.find((column) => column.pk === 1)?.name).toBe('server_id');
    const keys = db
      .prepare<[], { table: string; on_delete: string }>('PRAGMA foreign_key_list(server_audits)')
      .all();
    expect(keys).toEqual([expect.objectContaining({ table: 'servers', on_delete: 'CASCADE' })]);
    db.close();
  });
});

import path from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '#core/store/sqlite';
import { connection, STORES, useStore } from './fixtures';

// WP 5.18 (plan §3.1.3–§3.1.4): the MCP bridge's switch and sources, and each connection's access, held by the core in
// tables of their own, never in settings or on a connection. A row of access exists only while agents may read the
// connection, and goes with the connection.

describe.each(STORES)('%s store: mcp', (_name, make) => {
  const f = useStore(make);

  it('starts off, with every source off and no access', () => {
    expect(f.store.mcp.state()).toEqual({
      enabled: false,
      sources: { findings: false, requests: false, deploys: false },
    });
    expect(f.store.mcp.access()).toEqual([]);
  });

  it('keeps the switch and each source', () => {
    f.store.mcp.setEnabled(true);
    f.store.mcp.setSource('requests', true);
    expect(f.store.mcp.state()).toEqual({
      enabled: true,
      sources: { findings: false, requests: true, deploys: false },
    });
    f.store.mcp.setSource('requests', false);
    f.store.mcp.setEnabled(false);
    expect(f.store.mcp.state().enabled).toBe(false);
    expect(f.store.mcp.state().sources.requests).toBe(false);
  });

  it('sets, replaces and removes a connection’s access, ordered by connection id', () => {
    f.store.connections.save(connection('c2'));
    f.store.connections.save(connection('c1'));
    expect(f.store.mcp.setAccess({ connectionId: 'c2', writes: true, confirmedProtected: false })).toEqual({
      connectionId: 'c2',
      writes: true,
      confirmedProtected: false,
      updatedAt: '2026-10-02T10:00:00.000Z',
    });
    f.store.mcp.setAccess({ connectionId: 'c1', writes: false, confirmedProtected: true });
    f.clock.now = '2026-10-02T11:00:00.000Z';
    f.store.mcp.setAccess({ connectionId: 'c2', writes: false, confirmedProtected: false });
    expect(f.store.mcp.access()).toEqual([
      { connectionId: 'c1', writes: false, confirmedProtected: true, updatedAt: '2026-10-02T10:00:00.000Z' },
      { connectionId: 'c2', writes: false, confirmedProtected: false, updatedAt: '2026-10-02T11:00:00.000Z' },
    ]);
    expect(f.store.mcp.accessFor('c1')).toMatchObject({ confirmedProtected: true });
    f.store.mcp.removeAccess('c1');
    f.store.mcp.removeAccess('c1');
    expect(f.store.mcp.accessFor('c1')).toBeNull();
    expect(f.store.mcp.access().map((a) => a.connectionId)).toEqual(['c2']);
  });

  it('refuses access for a connection that doesn’t exist', () => {
    expect(() =>
      f.store.mcp.setAccess({ connectionId: 'nope', writes: false, confirmedProtected: false }),
    ).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(f.store.mcp.access()).toEqual([]);
  });

  it('removes the access with its connection', () => {
    f.store.connections.save(connection('c1'));
    f.store.mcp.setAccess({ connectionId: 'c1', writes: true, confirmedProtected: false });
    f.store.connections.delete('c1');
    expect(f.store.mcp.access()).toEqual([]);
    f.store.connections.save(connection('c1'));
    expect(f.store.mcp.accessFor('c1')).toBeNull();
  });

  it('fails once the store is closed', () => {
    f.store.close();
    expect(() => f.store.mcp.state()).toThrow(/closed/);
    expect(() => f.store.mcp.access()).toThrow(/closed/);
  });
});

describe('sqlite store: mcp on disk', () => {
  const f = useStore((options, dir) => createSqliteStore(path.join(dir, 'suite.db'), options));

  it('keeps the switch, the sources and the access across reopening, and nothing else', () => {
    f.store.connections.save(connection('c1'));
    f.store.mcp.setEnabled(true);
    f.store.mcp.setSource('deploys', true);
    f.store.mcp.setAccess({ connectionId: 'c1', writes: true, confirmedProtected: false });
    f.store.close();
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
    expect(f.store.mcp.state()).toEqual({
      enabled: true,
      sources: { findings: false, requests: false, deploys: true },
    });
    expect(f.store.mcp.access()).toHaveLength(1);
    f.store.close();
    const db = new Database(path.join(f.dir, 'suite.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT * FROM mcp_access').all()).toEqual([
        { connection_id: 'c1', writes: 1, confirmed_protected: 0, updated_at: '2026-10-02T10:00:00.000Z' },
      ]);
    } finally {
      db.close();
    }
  });
});

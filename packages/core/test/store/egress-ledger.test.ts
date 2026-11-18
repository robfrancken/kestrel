import type { EgressPurpose, EgressSource } from '@suite/contracts';
import type { LedgerUse } from '@suite/egress';
import { describe, expect, it } from 'vitest';

import { STORES, useStore } from './fixtures';

// The Network ledger's table (suite principles §3.4), in both stores: one row per host, port, protocol, applet and
// source, upserted on every use.

const purpose = (source: EgressSource, reason = 'database', applet = 'database'): EgressPurpose => ({
  applet,
  reason,
  source,
});
const use = (overrides: Partial<LedgerUse> = {}): LedgerUse => ({
  host: 'db.example.com',
  port: 5432,
  protocol: 'tcp',
  purpose: purpose({ kind: 'connection', id: 'c1' }),
  at: '2026-10-14T10:00:00.000Z',
  outcome: 'connected',
  ...overrides,
});

describe.each(STORES)('%s store: egress ledger', (_name, make) => {
  const f = useStore(make);

  it('starts empty', () => {
    expect(f.store.egressLedger.list()).toEqual([]);
  });

  it('adds up connections and refusals on one row; firstSeen stays, lastUsed and reason follow the latest', () => {
    f.store.egressLedger.record(use());
    f.store.egressLedger.record(use({ at: '2026-10-14T11:00:00.000Z', outcome: 'blocked' }));
    f.store.egressLedger.record(
      use({ at: '2026-10-14T12:00:00.000Z', purpose: purpose({ kind: 'connection', id: 'c1' }, 'backup') }),
    );
    expect(f.store.egressLedger.list()).toEqual([
      {
        host: 'db.example.com',
        port: 5432,
        protocol: 'tcp',
        applet: 'database',
        reason: 'backup',
        source: { kind: 'connection', id: 'c1' },
        firstSeen: '2026-10-14T10:00:00.000Z',
        lastUsed: '2026-10-14T12:00:00.000Z',
        count: 2,
        blocked: 1,
      },
    ]);
  });

  it('keeps a row per port, protocol, applet and source', () => {
    f.store.egressLedger.record(use());
    f.store.egressLedger.record(use({ port: 5433 }));
    f.store.egressLedger.record(use({ protocol: 'ssh' }));
    f.store.egressLedger.record(
      use({ purpose: purpose({ kind: 'connection', id: 'c1' }, 'database', 'code') }),
    );
    f.store.egressLedger.record(use({ purpose: purpose({ kind: 'connection', id: 'c2' }) }));
    expect(f.store.egressLedger.list()).toHaveLength(5);
  });

  it('round-trips every kind of source', () => {
    const sources: EgressSource[] = [
      { kind: 'connection', id: 'c1' },
      { kind: 'server', id: 's1' },
      { kind: 'account', id: 'a1' },
      { kind: 'provider', id: 'p1' },
      { kind: 'download', jobId: 'j1' },
      { kind: 'update' },
      { kind: 'tunnel', id: 't1' },
      { kind: 'site', id: 'site-1' },
      { kind: 'reviewWindow', id: 'w1' },
      { kind: 'sync', id: 'sync-1' },
      { kind: 'registry', id: 'registry-1' },
    ];
    for (const source of sources) f.store.egressLedger.record(use({ purpose: purpose(source) }));
    expect(
      f.store.egressLedger
        .list()
        .map((row) => row.source)
        .sort((a, b) => a.kind.localeCompare(b.kind)),
    ).toEqual([...sources].sort((a, b) => a.kind.localeCompare(b.kind)));
  });

  it('lists by applet, then host, then port', () => {
    f.store.egressLedger.record(use({ host: 'b.example.com' }));
    f.store.egressLedger.record(use({ host: 'a.example.com', port: 6000 }));
    f.store.egressLedger.record(use({ host: 'a.example.com', port: 5000 }));
    f.store.egressLedger.record(
      use({ host: 'z.example.com', purpose: purpose({ kind: 'update' }, 'update', 'code') }),
    );
    expect(f.store.egressLedger.list().map((row) => `${row.applet} ${row.host}:${row.port}`)).toEqual([
      'code z.example.com:5432',
      'database a.example.com:5000',
      'database a.example.com:6000',
      'database b.example.com:5432',
    ]);
  });
});

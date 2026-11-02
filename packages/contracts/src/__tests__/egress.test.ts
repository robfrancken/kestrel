import { describe, expect, it } from 'vitest';

import { EgressPurposeSchema, EgressSourceSchema, LedgerEntrySchema, type LedgerEntry } from '../index';

// Suite principles and shell design §3.2 and §3.4: why a connection is made, and the Network ledger.

describe('egress purposes (§3.2)', () => {
  it('parses every source kind and rejects an unknown one', () => {
    const sources = [
      { kind: 'connection', id: 'c1' },
      { kind: 'server', id: 's1' },
      { kind: 'account', id: 'github' },
      { kind: 'provider', id: 'hetzner' },
      { kind: 'download', jobId: 'j1' },
      { kind: 'update' },
      { kind: 'tunnel', id: 't1' },
      { kind: 'site', id: 'site-1' },
      // Review Phase 3 plan §3.1.4: a review window's hosts, while it is open.
      { kind: 'reviewWindow', id: 'b1' },
      // WP 5.2 (2.48.0): the plugin registry's signed list, by host.
      { kind: 'registry', id: 'raw.githubusercontent.com' },
    ];
    for (const source of sources) expect(EgressSourceSchema.parse(source), source.kind).toEqual(source);
    expect(EgressSourceSchema.safeParse({ kind: 'telemetry' }).success).toBe(false);
    expect(EgressSourceSchema.safeParse({ kind: 'download', id: 'j1' }).success).toBe(false);
  });

  it('names the applet and a short reason', () => {
    const purpose = {
      applet: 'database',
      reason: 'Connect to shop-prod',
      source: { kind: 'connection', id: 'c1' },
    };
    expect(EgressPurposeSchema.parse(purpose)).toEqual(purpose);
    for (const applet of ['shell', 'core'])
      expect(EgressPurposeSchema.safeParse({ ...purpose, applet }).success).toBe(true);
    expect(EgressPurposeSchema.safeParse({ ...purpose, applet: 'Database' }).success).toBe(false);
    expect(EgressPurposeSchema.safeParse({ ...purpose, reason: '' }).success).toBe(false);
    expect(EgressPurposeSchema.safeParse({ ...purpose, reason: 'x'.repeat(201) }).success).toBe(false);
  });
});

describe('the Network ledger (§3.4)', () => {
  const entry: LedgerEntry = {
    host: 'db.example.com',
    port: 5432,
    protocol: 'tcp',
    applet: 'database',
    reason: 'Connect to shop-prod',
    source: { kind: 'connection', id: 'c1' },
    sourceName: 'shop-prod',
    firstSeen: '2026-10-14T10:00:00.000Z',
    lastUsed: '2026-10-14T11:00:00.000Z',
    count: 3,
    blocked: 0,
    allowed: true,
  };

  it('parses an entry', () => {
    expect(LedgerEntrySchema.parse(entry)).toEqual(entry);
    expect(LedgerEntrySchema.parse({ ...entry, sourceName: null, source: { kind: 'update' } })).toMatchObject(
      {
        sourceName: null,
      },
    );
  });

  it('rejects a port outside 1–65535, negative counts and an unknown protocol', () => {
    for (const patch of [
      { port: 0 },
      { port: 65_536 },
      { port: 1.5 },
      { count: -1 },
      { blocked: -1 },
      { protocol: 'udp' },
      { host: '' },
    ])
      expect(LedgerEntrySchema.safeParse({ ...entry, ...patch }).success, JSON.stringify(patch)).toBe(false);
  });
});

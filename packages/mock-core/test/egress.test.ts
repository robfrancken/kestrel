import { describe, expect, it } from 'vitest';

import { ids, setup } from './helpers';

// egress.* in the mock core (suite principles §3.4): a canned Network ledger per scenario, named after the
// connections that still exist.

describe('egress.ledger', () => {
  it("lists prod-eu's first SSH hop, staging-shop's host and the update check", async () => {
    const { core, close } = setup();
    const rows = await core.egress.ledger();
    expect(
      rows.map((row) => [row.applet, row.host, row.port, row.protocol, row.sourceName, row.allowed]),
    ).toEqual([
      ['database', 'bastion.eu.example.com', 22, 'ssh', 'prod-eu', true],
      ['database', 'staging-db.example.com', 3306, 'tcp', 'staging-shop', true],
      ['shell', 'github.com', 443, 'https', null, true],
    ]);
    expect(rows[0]?.source).toEqual({ kind: 'connection', id: ids.prodEu });
    close();
  });

  it('shows a blocked attempt in the errors scenario', async () => {
    const { core, close } = setup({ scenario: 'errors' });
    const blocked = (await core.egress.ledger()).filter((row) => row.blocked > 0);
    expect(blocked).toEqual([expect.objectContaining({ count: 0, allowed: false })]);
    close();
  });

  it('is empty without fixtures', async () => {
    const { core, close } = setup({ scenario: 'empty' });
    expect(await core.egress.ledger()).toEqual([]);
    close();
  });

  it("marks a deleted connection's row as no longer allowed, without its name", async () => {
    const { core, close } = setup();
    await core.connections.delete({ id: ids.stagingShop });
    const row = (await core.egress.ledger()).find((r) => r.host === 'staging-db.example.com');
    expect(row).toMatchObject({ sourceName: null, allowed: false });
    close();
  });
});

describe('egress.export', () => {
  it("writes the ledger to the mock's pretend file system and reports its count", async () => {
    const { mock, core, close } = setup();
    const rows = await core.egress.ledger();
    expect(await core.egress.export({ filePath: '/tmp/ledger.json' })).toEqual({ count: rows.length });
    const written = JSON.parse(mock.state.files.get('/tmp/ledger.json') ?? 'null') as {
      entries: unknown[];
    } | null;
    expect(written?.entries).toEqual(rows);
    close();
  });
});

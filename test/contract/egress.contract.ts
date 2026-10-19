import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect } from 'vitest';

import { contract } from './_harness';
import { sqliteConnection } from './_harness/live';

// egress.* (suite principles §3.4). Owner: F2 (WP 11.2). The core starts with an empty ledger; the mock serves a
// scenario's canned rows.

contract('egress', ({ test }) => {
  test('lists the ledger, and opening a SQLite file adds no row: it opens no socket', async ({
    core,
    target,
  }) => {
    const before = await core.egress.ledger();
    expect(Array.isArray(before)).toBe(true);
    if (target === 'core') expect(before).toEqual([]);
    const id = await sqliteConnection(core, target);
    await core.connections.open({ id });
    await core.connections.close({ id });
    expect(await core.egress.ledger()).toEqual(before);
  });

  test('exports the ledger to a file and reports how many rows it wrote', async ({
    core,
    target,
    chooseFiles,
  }) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-egress-'));
    try {
      const filePath = path.join(dir, 'ledger.json');
      // The core writes only the path picked in the save dialog (ROB-99).
      if (target === 'core')
        await expect(core.egress.export({ filePath })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'notChosen' },
        });
      await chooseFiles([filePath], 'write');
      const rows = await core.egress.ledger();
      expect(await core.egress.export({ filePath })).toEqual({ count: rows.length });
      // The mock runs in a browser and writes nothing.
      if (target === 'core') {
        const written = JSON.parse(readFileSync(filePath, 'utf8')) as { entries: unknown[] };
        expect(written.entries).toEqual(rows);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

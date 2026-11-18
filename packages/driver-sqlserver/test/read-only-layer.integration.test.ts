import { randomBytes } from 'node:crypto';

import { afterAll, describe, expect, it, vi } from 'vitest';

import { closeAll, connect, SERVER } from './servers';
import { run } from './support';

// The security review of #436, item 1, against SQL Server 2022: a write the classifier misses, run in a read-only
// session inside the user's own transaction and then committed, leaves nothing behind. The seam: this file's read-only
// check lets INSERTs through, as a classifier gap would.

vi.mock('../src/read-only', async (load) => {
  const actual = await load<typeof import('../src/read-only')>();
  return {
    assertReadOnlyAllowed: (sql: string) =>
      /^\s*INSERT\b/i.test(sql) ? 'wrap' : actual.assertReadOnlyAllowed(sql),
  };
});

afterAll(closeAll);

describe.skipIf(SERVER === null)('the read-only layer: SQL Server 2022', () => {
  it('commits nothing a missed write did inside the user’s transaction', async () => {
    const table = `##suite_ro_${randomBytes(4).toString('hex')}`;
    const admin = await connect();
    await run(admin, `CREATE TABLE ${table} (id int)`);
    const session = await connect({ readOnly: true });
    await run(session, 'BEGIN');
    await run(session, `INSERT INTO ${table} VALUES (1)`);
    await run(session, 'COMMIT');
    expect((await run(admin, `SELECT COUNT(*) FROM ${table}`)).batches.flat()).toEqual([[0]]);
    await run(admin, `DROP TABLE ${table}`);
  });

  it('refuses SET NOEXEC, which would stop the rollback running', async () => {
    const session = await connect({ readOnly: true });
    await expect(run(session, 'SET NOEXEC ON')).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });
});

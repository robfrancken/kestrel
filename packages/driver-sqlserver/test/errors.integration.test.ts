import { randomBytes } from 'node:crypto';

import { afterAll, describe, expect, it } from 'vitest';

import { closeAll, connect, params, SERVER } from './servers';
import { run } from './support';

// WP 5.3 plan Task 3.4 against SQL Server 2022: server errors, deadlocks, and the password in no error.

afterAll(closeAll);

describe.skipIf(SERVER === null)('errors: SQL Server 2022', () => {
  it('places a syntax error in its batch', async () => {
    const session = await connect();
    await expect(run(session, 'SELECT 1\nSELECT 2\nSELEC x')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '102',
      position: { line: 3 },
    });
  });

  it('marks a deadlock victim retryable', async () => {
    const table = `##suite_deadlock_${randomBytes(4).toString('hex')}`;
    const [a, b] = [await connect(), await connect()];
    await run(
      a,
      `CREATE TABLE ${table} (id int PRIMARY KEY, v int); INSERT INTO ${table} VALUES (1, 0), (2, 0)`,
    );
    await run(a, 'BEGIN');
    await run(b, 'BEGIN');
    await run(a, `UPDATE ${table} SET v = 1 WHERE id = 1`);
    await run(b, `UPDATE ${table} SET v = 1 WHERE id = 2`);
    const results = await Promise.allSettled([
      run(a, `UPDATE ${table} SET v = 2 WHERE id = 2`),
      run(b, `UPDATE ${table} SET v = 2 WHERE id = 1`),
    ]);
    const victim = results.find((result) => result.status === 'rejected');
    expect(victim?.status === 'rejected' && victim.reason).toMatchObject({
      engineCode: '1205',
      retryable: true,
    });
    for (const session of [a, b]) await run(session, 'IF @@TRANCOUNT > 0 ROLLBACK').catch(() => undefined);
    await run(a, `DROP TABLE ${table}`);
  });

  it('keeps the password out of a failed login', async () => {
    const password = `wrong-${randomBytes(6).toString('hex')}`;
    const failure = await connect({ password }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'AUTH_FAILED' });
    expect(JSON.stringify(failure)).not.toContain(password);
    expect(String((failure as Error).message)).not.toContain(password);
    expect(params().password).not.toBe(password);
  });
});

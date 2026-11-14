import { CLICKHOUSE_SERVER } from '@suite/test-env';
import { afterAll, describe, expect, it } from 'vitest';

import { closeAll, connect } from './servers';

// WP 5.5 Task 3.2 against ClickHouse 26.8 (the dev run): connect over HTTP, its refusals, and the server's own list of
// table functions that reach outside.

afterAll(closeAll);

describe('connect: ClickHouse 26.8', () => {
  it('connects over plain HTTP to this computer', async () => {
    const session = await connect();
    expect(session.server.version).toMatch(/^26\.8\./);
    expect(session.server.versionNumber).toBeGreaterThanOrEqual(260800);
    expect(session.state.profileReadOnly).toBe(0);
    expect(session.state.readsAtReadonly).toBe(true);
  });

  it('loads the table functions the server marks allow_readonly = 0', async () => {
    const session = await connect();
    for (const name of ['url', 's3', 'remote'])
      expect(session.state.outsideFunctions.has(name), name).toBe(true);
    expect(session.state.outsideFunctions.has('numbers')).toBe(false);
  });

  it('refuses a wrong password with AUTH_FAILED, and names no password', async () => {
    const error = await connect({ password: 'wrong-pw-81b2' }).then(
      () => null,
      (e: unknown) => e as { code: string },
    );
    expect(error?.code).toBe('AUTH_FAILED');
    expect(JSON.stringify(error)).not.toContain('wrong-pw-81b2');
  });

  it('refuses an unknown database with DATABASE_NOT_FOUND', async () => {
    await expect(connect({ database: 'suite_no_such_database' })).rejects.toMatchObject({
      code: 'DATABASE_NOT_FOUND',
    });
  });

  it('refuses a readonly = 1 user with UNSUPPORTED', async () => {
    await expect(connect({ user: CLICKHOUSE_SERVER.readOnlyUser })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      hint: 'Use a user with readonly = 2, which is read-only too.',
    });
  });
});

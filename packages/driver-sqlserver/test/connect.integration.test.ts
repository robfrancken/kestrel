import type { ConnectParams } from '@suite/driver-api';
import { afterAll, describe, expect, it } from 'vitest';

import { closeAll, connect, SERVER, tlsFile } from './servers';
import { run } from './support';

// WP 5.3 plan Task 3.2 against SQL Server 2022: TLS modes, the login and the server facts.

const ssl = (mode: ConnectParams['ssl']['mode'], more: Partial<ConnectParams['ssl']> = {}) => ({
  ssl: { mode, ca: null, cert: null, key: null, servername: null, ...more },
});
const encrypted = async (overrides: Partial<ConnectParams>) => {
  const session = await connect(overrides);
  const ran = await run(
    session,
    'SELECT encrypt_option FROM sys.dm_exec_connections WHERE session_id = @@SPID',
  );
  return ran.batches.flat()[0]?.[0];
};

afterAll(closeAll);

describe.skipIf(SERVER === null)('connect: SQL Server 2022', () => {
  it('reads the server facts', async () => {
    const session = await connect();
    expect(session.server.version).toMatch(/^16\.0\./);
    expect(session.server.versionNumber).toBeGreaterThanOrEqual(160000);
    expect(session.server.flavor).toBeNull();
    expect(Number(session.backendId)).toBeGreaterThan(0);
    expect(await session.currentDatabase()).toBe('master');
    expect(await session.currentSchema()).toBe('dbo');
  });

  it('encrypts with require, without checking the certificate', async () => {
    expect(await encrypted(ssl('require', { ca: tlsFile('other-ca.crt') }))).toBe('TRUE');
  });

  it('checks the chain and the host name with verify-full', async () => {
    expect(await encrypted({ host: 'localhost', ...ssl('verify-full', { ca: tlsFile('ca.crt') }) })).toBe(
      'TRUE',
    );
    await expect(
      connect({ host: 'localhost', ...ssl('verify-full', { ca: tlsFile('other-ca.crt') }) }),
    ).rejects.toMatchObject({ code: 'TLS_ERROR' });
    await expect(
      connect({ ...ssl('verify-full', { ca: tlsFile('ca.crt'), servername: 'wrong.example' }) }),
    ).rejects.toMatchObject({ code: 'TLS_ERROR' });
  });

  it('sends unencrypted TDS to this computer when asked', async () => {
    expect(await encrypted(ssl('disable'))).toBe('FALSE');
  });

  it('maps a wrong password and a missing database', async () => {
    await expect(connect({ password: 'not-the-password' })).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    await expect(connect({ database: 'suite_no_such_database' })).rejects.toMatchObject({
      code: 'DATABASE_NOT_FOUND',
    });
  });

  it("names the app, not this computer, in the server's sessions list", async () => {
    const session = await connect();
    const ran = await run(
      session,
      'SELECT host_name(), program_name FROM sys.dm_exec_sessions WHERE session_id = @@SPID',
    );
    expect(ran.batches.flat()[0]).toEqual(['suite-test', 'suite-test']);
  });
});

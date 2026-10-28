import type { DriverSession } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { cancelSqlserver } from '../src/cancel';
import { fakeTds, run, session, tediousError } from './support';

// WP 5.3 plan §2.5: cancel is an attention on the session's own socket, so it opens nothing.

describe('cancelSqlserver', () => {
  it('cancels the running batch, which ends CANCELLED, and the session stays usable', async () => {
    const port = fakeTds((sql) => (sql.startsWith('WAITFOR') ? { hang: true } : undefined));
    const target = session(port);
    const running = run(target, "WAITFOR DELAY '00:00:30'");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await cancelSqlserver(target);
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(port.cancels).toBe(1);
    expect(target.isAlive()).toBe(true);
    await expect(run(target, 'SELECT 1')).resolves.toBeDefined();
  });

  it("reports tedious's own timeout during a request as TIMEOUT", async () => {
    const port = fakeTds(() => ({
      error: tediousError('Timeout: Request failed to complete in 5000ms', 'ETIMEOUT'),
    }));
    await expect(run(session(port), 'SELECT 1')).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it("refuses a session that isn't SQL Server's", async () => {
    await expect(cancelSqlserver({} as DriverSession)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

import { LOCKS_MAX, SERVER_VARIABLES_MAX, type ServerLock, type ServerVariable } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { listLocks, serverStatus, serverVariables } from '#core/activity/server';
import { setupActivity, withMembers } from './support';

// activity.locks, .status and .variables (WP 5.10 plan §2.3, Task 4.1): the driver's answer from the meta session,
// capped, with each lock's relation given the connection's id.

const signal = (): AbortSignal => new AbortController().signal;
const connection = { connectionId: 'conn-1' };

const lock = (processId: string): ServerLock => ({
  processId,
  lockType: 'relation',
  mode: 'RowExclusiveLock',
  granted: false,
  relation: { connectionId: '', database: 'postgres', schema: 'public', name: 'items', kind: 'table' },
});

const variable = (name: string): ServerVariable => ({
  name,
  value: '1',
  source: 'default',
  pendingRestart: false,
  description: null,
});

describe('server reads', () => {
  it("gives each lock's relation the connection's id, and caps the list", async () => {
    const t = await setupActivity({
      descriptor: withMembers(() => ({
        locks: () => Promise.resolve(Array.from({ length: LOCKS_MAX + 1 }, (_, i) => lock(String(i + 1)))),
      })),
    });
    const { items, truncated } = await listLocks(t.deps, connection, signal());
    expect(items).toHaveLength(LOCKS_MAX);
    expect(truncated).toBe(true);
    expect(items[0]?.relation?.connectionId).toBe('conn-1');
  });

  it('lists the locks of open transactions', async () => {
    const t = await setupActivity();
    const other = await t.otherClient();
    await other.execute('BEGIN', {
      signal: signal(),
      batchSize: 1,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });
    const { items } = await listLocks(t.deps, connection, signal());
    expect(items.map((item) => item.processId)).toContain(other.backendId);
  });

  it('caps the variables', async () => {
    const t = await setupActivity({
      descriptor: withMembers(() => ({
        serverVariables: () =>
          Promise.resolve(Array.from({ length: SERVER_VARIABLES_MAX + 1 }, (_, i) => variable(`v${i}`))),
      })),
    });
    expect(await serverVariables(t.deps, { ...connection, kind: 'variables' }, signal())).toHaveLength(
      SERVER_VARIABLES_MAX,
    );
  });

  it('passes the status through, limitedBy included', async () => {
    const t = await setupActivity({
      descriptor: withMembers((fake) => ({
        serverStatus: async (session, opts) => {
          const status = await fake.descriptor.serverStatus?.(session, opts);
          if (!status) throw new Error('The fake driver has a status');
          return { ...status, limitedBy: 'PROCESS' };
        },
      })),
    });
    expect(await serverStatus(t.deps, connection, signal())).toMatchObject({
      version: 'Fake 1.0',
      limitedBy: 'PROCESS',
    });
  });

  it('reads the status counters and the settings', async () => {
    const t = await setupActivity();
    const settings = await serverVariables(t.deps, { ...connection, kind: 'variables' }, signal());
    expect(settings.map((setting) => setting.name)).toContain('max_connections');
    const counters = await serverVariables(t.deps, { ...connection, kind: 'status' }, signal());
    expect(counters.map((counter) => counter.name)).toContain('sessions');
  });
});

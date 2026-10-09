import { describe, expect, it } from 'vitest';

import { startWithConnection } from './core';

// safety.* handlers (spec 02 §5.15) through startCore and a real RPC client.

describe('safety.classify', () => {
  it("splits with the connection's driver dialect and classifies, open or not", async () => {
    const { client } = startWithConnection();
    // Dollar quoting only splits correctly with the Postgres dialect the FakeDriver reports.
    const sql = 'SELECT $$a;b$$; DELETE FROM t';
    const expected = [
      { index: 0, sql: 'SELECT $$a;b$$', start: 0, end: 14, classification: { kind: 'read' } },
      {
        index: 1,
        sql: 'DELETE FROM t',
        start: 16,
        end: 29,
        classification: { kind: 'write', destructive: true },
      },
    ];
    expect((await client.safety.classify({ connectionId: 'conn-1', sql })).statements).toMatchObject(
      expected,
    );
    await client.connections.open({ id: 'conn-1' });
    expect((await client.safety.classify({ connectionId: 'conn-1', sql })).statements).toMatchObject(
      expected,
    );
  });

  it('answers NOT_FOUND for an unknown connection', async () => {
    const { client } = startWithConnection();
    await expect(client.safety.classify({ connectionId: 'nope', sql: 'SELECT 1' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('safety.level', () => {
  it('reports the effective level and its source', async () => {
    const { client } = startWithConnection({ config: { safeMode: 'readOnly' } });
    expect(await client.safety.level({ connectionId: 'conn-1' })).toEqual({
      level: 'readOnly',
      source: 'connection',
    });
    await expect(client.safety.level({ connectionId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('falls back to the environment default', async () => {
    const { client, store } = startWithConnection({ config: { environment: 'production' } });
    expect(await client.safety.level({ connectionId: 'conn-1' })).toEqual({
      level: store.settings.get()['safety.defaultLevels'].production,
      source: 'environmentDefault',
    });
  });
});

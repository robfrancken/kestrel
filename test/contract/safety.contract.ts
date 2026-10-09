import type { ConnectionDraft } from '@suite/contracts';
import { expect } from 'vitest';

import { contract } from './_harness';

// safety.* (spec 02 §5.15). Owner: WP 1.6. Classifying needs the driver's dialect, which the core's built-in drivers
// provide from WP 1.3 on; packages/core/test/safety covers it with FakeDriver meanwhile.

const LIVE = { mockOnly: '1.3' };

const draft = (extra: Partial<ConnectionDraft> = {}): ConnectionDraft => ({
  name: 'Safety',
  engine: 'sqlite',
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: null,
  port: null,
  socketPath: null,
  database: null,
  user: null,
  file: '/tmp/safety.db',
  ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
  ...extra,
});

contract('safety', ({ test }) => {
  test("reports the connection's own level", async ({ core }) => {
    const saved = await core.connections.save({ draft: draft({ safeMode: 'readOnly' }) });
    expect(await core.safety.level({ connectionId: saved.id })).toEqual({
      level: 'readOnly',
      source: 'connection',
    });
  });

  test("falls back to the environment's default level", async ({ core }) => {
    const saved = await core.connections.save({ draft: draft({ environment: 'production' }) });
    const settings = await core.settings.get();
    expect(await core.safety.level({ connectionId: saved.id })).toEqual({
      level: settings['safety.defaultLevels'].production,
      source: 'environmentDefault',
    });
  });

  test('answers NOT_FOUND for an unknown connection', async ({ core }) => {
    await expect(core.safety.level({ connectionId: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      core.safety.classify({ connectionId: 'no-such-connection', sql: 'SELECT 1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test(
    'splits and classifies a script with offsets in the text',
    async ({ core }) => {
      const saved = await core.connections.save({ draft: draft() });
      const { statements } = await core.safety.classify({
        connectionId: saved.id,
        sql: 'SELECT 1; DROP TABLE t',
      });
      expect(statements).toMatchObject([
        { index: 0, sql: 'SELECT 1', start: 0, end: 8, classification: { kind: 'read', destructive: false } },
        {
          index: 1,
          sql: 'DROP TABLE t',
          start: 10,
          end: 22,
          classification: { kind: 'ddl', destructive: true },
        },
      ]);
    },
    LIVE,
  );
});

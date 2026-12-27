import type { ConnectionDraft } from '@suite/contracts';
import { expect } from 'vitest';

import { contract } from './_harness';

// connections.proposals.* (2.84.0, 02 §5.ci): the connections agents proposed over MCP, held in memory until the user
// saves one with its password or dismisses it. Neither target starts with one: only an agent makes them (the core's
// bridge tests and the mock's `agent-proposal` scenario cover a waiting one).

const draft: ConnectionDraft = {
  name: 'migrationexplorer',
  engine: 'mysql',
  groupId: null,
  color: null,
  environment: 'local',
  safeMode: 'default',
  host: '127.0.0.1',
  port: 3306,
  socketPath: null,
  database: 'migrationexplorer',
  user: 'root',
  file: null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
};

contract('connections.proposals', ({ test }) => {
  test('none waits at start, and a dismiss of one that’s gone does nothing', async ({ core }) => {
    await expect(core.connections.proposals.list()).resolves.toEqual([]);
    await expect(core.connections.proposals.dismiss({ id: 'prop_gone' })).resolves.toBeNull();
  });

  test('refuses an id that isn’t one before anything runs', async ({ core }) => {
    await expect(core.connections.proposals.dismiss({ id: '../x' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test('a save or test with a proposal that’s gone is refused proposalGone, and saves nothing', async ({
    core,
  }) => {
    const before = (await core.connections.list()).connections.length;
    const passwordFrom = { kind: 'proposal', proposalId: 'prop_gone' } as const;
    const gone = { code: 'INVALID_INPUT', data: { reason: 'proposalGone' } };
    await expect(core.connections.save({ draft, passwordFrom })).rejects.toMatchObject(gone);
    await expect(core.connections.test({ draft, passwordFrom })).rejects.toMatchObject(gone);
    expect((await core.connections.list()).connections).toHaveLength(before);
  });
});

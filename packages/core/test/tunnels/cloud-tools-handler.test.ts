import path from 'node:path';

import { createFakeDriver } from '@suite/driver-api';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { fakeMain } from '../runtime/fakes';

// connections.cloud.tools (WP 5.19 plan §3.1.3): each cloud tool's status, in CLOUD_TOOLS' order. A tool at a
// configured path asks main's box on the calling window first, one box at a time, and runs nothing if declined.

const BIN = path.join(import.meta.dirname, 'fixtures', 'bin');

const handles: CoreHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
});

function start(confirmProgram: boolean) {
  const main = fakeMain({ confirmProgram });
  const store = createMemoryStore();
  store.settings.set('connections.kubectlPath', path.join(BIN, 'kubectl'));
  store.settings.set('connections.azCliPath', path.join(BIN, 'az'));
  store.settings.set('connections.cloudSqlProxyPath', path.join(BIN, 'cloud-sql-proxy'));
  const core = startCore({
    parentPort: null,
    paths: { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' },
    store,
    logger: silentLogger,
    validateResults: true,
    drivers: [createFakeDriver().descriptor],
    main: main.main,
  });
  handles.push(core);
  const [client, server] = createMemoryPair();
  core.connect(server);
  return {
    client: createCoreClient(client, { windowId: 'w1', validateResults: true }),
    programs: main.programs,
  };
}

describe.skipIf(process.platform === 'win32')('connections.cloud.tools', () => {
  it('lists the five tools, asking for each configured one on the calling window', async () => {
    const { client, programs } = start(true);
    const { tools } = await client.connections.cloud.tools();
    expect(tools.map((t) => t.tool)).toEqual([
      'aws',
      'sessionManagerPlugin',
      'kubectl',
      'az',
      'cloudSqlProxy',
    ]);
    expect(tools[2]).toEqual({
      tool: 'kubectl',
      path: path.join(BIN, 'kubectl'),
      version: 'v1.31.2',
      configured: true,
      problem: null,
    });
    expect(tools[3]).toMatchObject({ tool: 'az', version: '2.66.0', configured: true, problem: null });
    // B10 (2.74.0): Google's Cloud SQL Auth Proxy, its version from `--version`.
    expect(tools[4]).toEqual({
      tool: 'cloudSqlProxy',
      path: path.join(BIN, 'cloud-sql-proxy'),
      version: '2.14.1',
      configured: true,
      problem: null,
    });
    for (const tool of tools) expect(tool.path === null).toBe(tool.problem === 'missing');
    expect(programs).toEqual([
      { windowId: 'w1', use: 'kubectl', name: 'kubectl', program: path.join(BIN, 'kubectl'), args: [] },
      { windowId: 'w1', use: 'azCli', name: 'az', program: path.join(BIN, 'az'), args: [] },
      {
        windowId: 'w1',
        use: 'cloudSqlProxy',
        name: 'cloud-sql-proxy',
        program: path.join(BIN, 'cloud-sql-proxy'),
        args: [],
      },
    ]);
  });

  it('a declined tool is notApproved, with no version', async () => {
    const { client } = start(false);
    const { tools } = await client.connections.cloud.tools();
    expect(tools.find((t) => t.tool === 'kubectl')).toEqual({
      tool: 'kubectl',
      path: path.join(BIN, 'kubectl'),
      version: null,
      configured: true,
      problem: 'notApproved',
    });
  });
});

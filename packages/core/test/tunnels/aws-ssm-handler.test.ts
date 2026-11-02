import path from 'node:path';

import { createFakeDriver } from '@suite/driver-api';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { fakeMain } from '../runtime/fakes';

// connections.cloud.awsProfiles (WP 5.19 §3.6): the profiles the configured AWS CLI lists, once main's box approved it
// on the calling window; declined, nothing runs.

const AWS = path.join(import.meta.dirname, 'fixtures', 'bin', 'aws');

const handles: CoreHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
});

function start(confirmProgram: boolean) {
  const main = fakeMain({ confirmProgram });
  const store = createMemoryStore();
  store.settings.set('connections.awsCliPath', AWS);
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

describe.skipIf(process.platform === 'win32')('connections.cloud.awsProfiles', () => {
  it("lists the configured aws's profiles after asking on the calling window", async () => {
    const { client, programs } = start(true);
    const { profiles } = await client.connections.cloud.awsProfiles();
    expect(profiles).toEqual(['default', 'dev', 'prod-sso']);
    expect(programs).toEqual([{ windowId: 'w1', use: 'awsCli', name: 'aws', program: AWS, args: [] }]);
  });

  it('runs nothing when the box is declined', async () => {
    const { client } = start(false);
    await expect(client.connections.cloud.awsProfiles()).rejects.toMatchObject({
      code: expect.any(String) as string,
    });
  });
});

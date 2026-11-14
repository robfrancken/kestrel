import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createFakeDriver } from '@suite/driver-api';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { fakeMain } from '../runtime/fakes';

// connections.cloud.awsProfiles (WP 5.19 §3.6): the profiles the configured AWS CLI lists, once main's box approved it
// on the calling window; declined, nothing runs.

const AWS = path.join(import.meta.dirname, 'fixtures', 'bin', 'aws');

const handles: CoreHandle[] = [];
/** Every run of the fake CLI, one JSON line each (FAKE_CLOUD_LOG, which the core's environment passes to aws). */
let log = '';
let temp = '';
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-aws-handler-'));
  log = path.join(temp, 'runs.log');
  vi.stubEnv('FAKE_CLOUD_LOG', log);
});
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  vi.unstubAllEnvs();
  rmSync(temp, { recursive: true, force: true });
});
const runs = (): string[] =>
  existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];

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
    expect(runs()).toHaveLength(1);
  });

  it('runs nothing when the box is declined', async () => {
    const { client } = start(false);
    // Review of #494, L3: declined is PROMPT_CANCELLED, and aws never started.
    await expect(client.connections.cloud.awsProfiles()).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(runs()).toEqual([]);
  });
});

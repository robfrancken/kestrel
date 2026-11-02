import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionDraft } from '@suite/contracts';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { installFakeDriver } from './fixtures/install-fake';

// WP 5.1 PR 6: a driver installed in <dataDir>/drivers is listed by drivers.list beside the built-in ones, a URL with
// its scheme routes to it (review of #482, item 5: one driver per scheme), and a connection runs through its process.
// A core without a drivers folder lists the built-ins alone.

const handles: { core: CoreHandle; dir: string }[] = [];
afterEach(() => {
  for (const { core, dir } of handles.splice(0)) {
    core.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function start(install: boolean) {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-registration-'));
  if (install) await installFakeDriver(dir, { id: 'fake-driver', engine: 'fakex' });
  const core = startCore({
    parentPort: null,
    paths: { dataDir: dir, tempDir: path.join(dir, 'tmp'), logsDir: path.join(dir, 'logs') },
    store: createMemoryStore(),
    logger: silentLogger,
    validateResults: true,
  });
  handles.push({ core, dir });
  const [transport, server] = createMemoryPair();
  core.connect(server);
  return createCoreClient(transport, { windowId: 'test', validateResults: true });
}

const draft = (engine: string): ConnectionDraft => ({
  name: engine,
  engine,
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: null,
  port: null,
  socketPath: null,
  database: 'postgres',
  user: 'tester',
  file: null,
  ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
});

describe.runIf(process.platform !== 'win32')('external drivers in the core', () => {
  it('lists an installed driver with its source, and routes its URL scheme to it', async () => {
    const core = await start(true);
    const listed = (await core.drivers.list()).find((driver) => driver.engine === 'fakex');
    expect(listed).toMatchObject({ external: { driverId: 'fake-driver', version: '0.1.0' } });
    expect(listed?.unavailable).toBeUndefined();
    const parsed = await core.connections.parseUrl({ url: 'fakex://tester@localhost/postgres' });
    expect(parsed.draft.engine).toBe('fakex');
    await expect(core.connections.parseUrl({ url: 'https://example.com/db' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('connects through the driver’s process', async () => {
    const core = await start(true);
    const result = await core.connections.test({ draft: draft('fakex') });
    expect(result).toMatchObject({ ok: true });
  });

  // Approval change 8 (R8): for a host that isn't this computer, the driver must reach it through the relay, so the
  // egress gate decides and the ledger lists it. The fake connects to nothing, so the core refuses the session.
  it('refuses a remote session whose driver never connected through the relay', async () => {
    const core = await start(true);
    const result = await core.connections.test({
      draft: { ...draft('fakex'), host: 'db.example.test', port: 5432 },
    });
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toMatch(/network gate/);
  });

  it('lists only the built-in drivers without a drivers folder', async () => {
    const core = await start(false);
    expect((await core.drivers.list()).some((driver) => driver.external)).toBe(false);
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionDraft } from '@suite/contracts';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import type { Logger } from '#core/services';
import { recordingLogger } from './fixtures';
import { alive, until } from './harness';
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

async function start(
  install: boolean,
  extra: {
    args?: string[];
    before?: (dir: string, store: ReturnType<typeof createMemoryStore>) => Promise<void>;
    logger?: Logger;
  } = {},
) {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-registration-'));
  // WP 5.2: installed with its record, as Drivers would, so discovery trusts it.
  const store = createMemoryStore();
  await extra.before?.(dir, store);
  if (install)
    await installFakeDriver(dir, { id: 'fake-driver', engine: 'fakex', args: extra.args ?? [], store });
  const core = startCore({
    parentPort: null,
    paths: { dataDir: dir, tempDir: path.join(dir, 'tmp'), logsDir: path.join(dir, 'logs') },
    store,
    logger: extra.logger ?? silentLogger,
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

  // Review of #493, H1: a manifest whose two engines claim one URL scheme can't stop the core starting.
  it('starts, without it, when a driver’s own engines claim one URL scheme twice', async () => {
    const core = await start(true, {
      before: async (dir, store) => {
        const { manifest } = await installFakeDriver(dir, { id: 'twice-driver', engine: 'twice-a', store });
        const [engine] = manifest.engines;
        const second = { ...engine!, info: { ...engine!.info, engine: 'twice-b', urlSchemes: ['twice-a'] } };
        await installFakeDriver(dir, {
          id: 'twice-driver',
          engine: 'twice-a',
          manifest: { engines: [engine!, second] },
        });
      },
    });
    const engines = (await core.drivers.list()).map((driver) => driver.engine);
    expect(engines).toContain('fakex');
    expect(engines).not.toContain('twice-a');
  });

  // Review of #493, H2: the core's close kills every driver at once, without waiting, so none outlives a core that
  // exits right after (core-entry.ts), even one that ignores its stdin's end.
  it('kills a running driver on close, without awaiting, even one that ignores stdin’s end', async () => {
    const logger = recordingLogger();
    const handle = handles.length;
    const core = await start(true, { args: ['--ignore-stdin-end', '--report-pid'], logger });
    await core.connections.test({ draft: draft('fakex') });
    await until(() => logger.lines.some((line) => JSON.stringify(line).includes('pid: ')));
    const line = JSON.stringify(logger.lines.find((entry) => JSON.stringify(entry).includes('pid: ')));
    const pid = Number(/pid: (\d+)/.exec(line)?.[1]);
    expect(alive(pid)).toBe(true);
    const { core: started, dir } = handles.splice(handle, 1)[0]!;
    started.close();
    rmSync(dir, { recursive: true, force: true });
    await until(() => !alive(pid), 1000);
  });

  it('lists only the built-in drivers without a drivers folder', async () => {
    const core = await start(false);
    expect((await core.drivers.list()).some((driver) => driver.external)).toBe(false);
  });
});

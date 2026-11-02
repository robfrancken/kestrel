import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { loadExternalDrivers } from '#core/external-drivers';
import { killLeftovers } from '#core/jobs/tracked';
import { createMemoryStore } from '#core/store/memory';
import { recordingLogger } from './fixtures';
import { installFakeDriver } from './fixtures/install-fake';
import { alive, params, until } from './harness';

// WP 5.1 PR 6 Step 6 (on WP 5.19's tracked_processes, #490): each running driver has a row with the identity its
// process had, so a core killed with SIGKILL leaves the row and the next start kills the driver while it is still that
// process. A driver that stops normally removes its row.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function loaded(args: string[] = []) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-leftovers-'));
  dirs.push(dataDir);
  await installFakeDriver(dataDir, { args });
  const store = createMemoryStore();
  const logger = recordingLogger();
  const external = loadExternalDrivers({ dataDir, builtins: [], logger, tracked: store.trackedProcesses });
  const [descriptor] = external.descriptors;
  if (!descriptor) throw new Error('No external driver');
  return { store, logger, external, descriptor };
}

describe.runIf(process.platform !== 'win32')('a driver’s process across a killed core', () => {
  it('is recorded while it runs, and forgotten when it stops', async () => {
    const { store, external, descriptor } = await loaded();
    const session = await descriptor.connect(params(), new AbortController().signal);
    await until(() => store.trackedProcesses.list().length === 1);
    expect(store.trackedProcesses.list()[0]).toMatchObject({
      kind: 'externalDriver',
      owner: 'externalDriver:fake-driver',
    });
    await session.close();
    await external.stop();
    await until(() => store.trackedProcesses.list().length === 0);
  });

  it('is killed at the next start while it is still that process', async () => {
    const { store, logger, descriptor } = await loaded(['--ignore-stdin-end']);
    await descriptor.connect(params(), new AbortController().signal);
    await until(() => store.trackedProcesses.list().length === 1);
    const [row] = store.trackedProcesses.list();
    // The core "dies": nothing stops the driver, and its row stays for the next start.
    expect(alive(row!.pid)).toBe(true);
    expect(await killLeftovers({ tracked: store.trackedProcesses, platform: process.platform, logger })).toBe(
      1,
    );
    await until(() => !alive(row!.pid), 2000);
    expect(store.trackedProcesses.list()).toEqual([]);
  });
});

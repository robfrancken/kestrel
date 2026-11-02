import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { processIdentity } from '#core/jobs/identity';
import { spawnInGroup } from '#core/jobs/process-tree';
import { killLeftovers, type TrackedProcess } from '#core/jobs/tracked';
import { silentLogger } from '#core/server/logger';
import { startCore, type CoreHandle } from '#core/start';
import { createMemoryStore } from '#core/store/memory';

// Cloud tunnels plan §3.4.1: a child the core recorded and didn't stop (a SIGKILLed core, a crash) is killed at the next
// start, but only while its pid is still that process: the same program, started within 2 s. A pid the system handed
// to another program is left alone. Startup never waits for the clean-up.

const isWindows = process.platform === 'win32';

/** A child that holds a loopback port and ignores SIGTERM, as a stuck tunnel tool can; it prints its port. */
const STUBBORN = [
  "process.on('SIGTERM', () => {});",
  "const server = require('node:net').createServer().listen(0, '127.0.0.1', () => {",
  '  process.stdout.write(`${server.address().port}\\n`);',
  '});',
].join('\n');

const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL');
});

async function stubborn(): Promise<{ child: ChildProcess; pid: number; port: number }> {
  const child = spawnInGroup(process.execPath, ['-e', STUBBORN], { stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(child);
  const port = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.stdout?.once('data', (chunk: Buffer) => resolve(Number(chunk.toString().trim())));
  });
  return { child, pid: child.pid!, port };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const exited = (child: ChildProcess) =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise<void>((resolve) => child.once('exit', () => resolve()));

/** Whether `port` can be listened on again on loopback. */
const portFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });

async function recorded(pid: number, extra: Partial<TrackedProcess> = {}): Promise<TrackedProcess> {
  const identity = await processIdentity(pid, process.platform);
  if (identity === null) throw new Error(`no identity for ${pid}`);
  return {
    kind: 'cloudTunnel',
    owner: 'cloudTunnel:c1',
    pid,
    program: identity.program,
    startedAt: identity.startedAt.toISOString(),
    ...extra,
  };
}

describe('killLeftovers', () => {
  it.skipIf(isWindows)(
    'kills a recorded child that is still running and ignores SIGTERM, and frees its port',
    async () => {
      const store = createMemoryStore();
      const { child, pid, port } = await stubborn();
      store.trackedProcesses.add(await recorded(pid));

      const killed = await killLeftovers({
        tracked: store.trackedProcesses,
        platform: process.platform,
        logger: silentLogger,
      });

      expect(killed).toBe(1);
      await exited(child);
      expect(child.signalCode).toBe('SIGKILL');
      expect(alive(pid)).toBe(false);
      await expect(portFree(port)).resolves.toBe(true);
      expect(store.trackedProcesses.list()).toEqual([]);
    },
    15_000,
  );

  it.skipIf(isWindows)(
    'leaves a recorded pid whose identity differs, and still drops its row',
    async () => {
      const store = createMemoryStore();
      const other = await stubborn();
      const later = await stubborn();
      const otherRow = await recorded(other.pid);
      // Another program now has this pid; and this one started an hour after the recorded time.
      store.trackedProcesses.add({ ...otherRow, program: '/usr/local/bin/session-manager-plugin' });
      const laterRow = await recorded(later.pid);
      store.trackedProcesses.add({
        ...laterRow,
        startedAt: new Date(Date.parse(laterRow.startedAt) - 3_600_000).toISOString(),
      });

      const killed = await killLeftovers({
        tracked: store.trackedProcesses,
        platform: process.platform,
        logger: silentLogger,
      });

      expect(killed).toBe(0);
      expect(alive(other.pid)).toBe(true);
      expect(alive(later.pid)).toBe(true);
      expect(store.trackedProcesses.list()).toEqual([]);
    },
    15_000,
  );

  it('removes every row: killed, gone, reused or unreadable', async () => {
    const store = createMemoryStore();
    const startedAt = '2026-10-02T10:00:00.000Z';
    const row = (pid: number, kind: TrackedProcess['kind'] = 'cloudTunnel'): TrackedProcess => ({
      kind,
      owner: `${kind}:x`,
      pid,
      program: '/usr/local/bin/aws',
      startedAt,
    });
    store.trackedProcesses.add(row(1));
    store.trackedProcesses.add(row(2));
    store.trackedProcesses.add(row(3, 'externalDriver'));
    store.trackedProcesses.add(row(4));
    const killTree = vi.fn();
    const identity = vi.fn((pid: number) => {
      if (pid === 1) return Promise.resolve({ program: 'aws', startedAt: new Date(startedAt) });
      if (pid === 2) return Promise.resolve(null);
      if (pid === 3) return Promise.resolve({ program: 'python3', startedAt: new Date(startedAt) });
      return Promise.reject(new Error('ps failed'));
    });

    const killed = await killLeftovers({
      tracked: store.trackedProcesses,
      platform: 'linux',
      logger: silentLogger,
      identity,
      killTree,
    });

    expect(killed).toBe(1);
    expect(killTree.mock.calls).toEqual([[1]]);
    expect(store.trackedProcesses.list()).toEqual([]);
  });

  it('kills nothing when nothing was recorded', async () => {
    const killTree = vi.fn();
    await expect(
      killLeftovers({
        tracked: createMemoryStore().trackedProcesses,
        platform: 'linux',
        logger: silentLogger,
        killTree,
      }),
    ).resolves.toBe(0);
    expect(killTree).not.toHaveBeenCalled();
  });
});

describe('startCore and the leftovers', () => {
  const handles: CoreHandle[] = [];
  afterEach(() => {
    for (const handle of handles.splice(0)) handle.close();
  });

  it.skipIf(isWindows)(
    'starts without waiting for the clean-up, which then runs in the background',
    async () => {
      // A child that has exited: its pid is gone, so the clean-up only reads its identity and drops the row.
      const gone = spawnInGroup(process.execPath, ['-e', ''], { stdio: 'ignore' });
      await exited(gone);
      const store = createMemoryStore();
      const row: TrackedProcess = {
        kind: 'cloudTunnel',
        owner: 'cloudTunnel:c1',
        pid: gone.pid!,
        program: process.execPath,
        startedAt: new Date().toISOString(),
      };
      store.trackedProcesses.add(row);

      const handle = startCore({
        parentPort: null,
        paths: { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' },
        store,
        logger: silentLogger,
      });
      handles.push(handle);

      // startCore has returned, and the identity lookup (a `ps` call) hasn't answered yet.
      expect(store.trackedProcesses.list()).toEqual([row]);
      await vi.waitFor(() => expect(store.trackedProcesses.list()).toEqual([]), { timeout: 5_000 });
    },
  );
});

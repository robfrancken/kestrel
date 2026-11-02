import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '#core/store/sqlite';
import type { TrackedProcess } from '#core/store/types';
import { STORES, useStore } from './fixtures';

// Cloud tunnels plan §3.4.1: the child processes the core started and must not outlive it (cloud tunnels, external
// driver hosts), by owner and pid, in both stores. The next start kills each one that is still that process.

const tunnel: TrackedProcess = {
  kind: 'cloudTunnel',
  owner: 'cloudTunnel:c1',
  pid: 4242,
  program: '/usr/local/bin/aws',
  startedAt: '2026-10-02T10:00:00.000Z',
};
const driver: TrackedProcess = {
  kind: 'externalDriver',
  owner: 'externalDriver:duckdb',
  pid: 99,
  program: 'node',
  startedAt: '2026-10-02T10:00:01.000Z',
};

describe.each(STORES)('%s store: tracked processes', (_name, make) => {
  const f = useStore(make);

  it('holds nothing until one is added', () => {
    expect(f.store.trackedProcesses.list()).toEqual([]);
  });

  it('lists what was added, by owner then pid', () => {
    f.store.trackedProcesses.add(tunnel);
    f.store.trackedProcesses.add(driver);
    f.store.trackedProcesses.add({ ...tunnel, pid: 7 });
    expect(f.store.trackedProcesses.list()).toEqual([{ ...tunnel, pid: 7 }, tunnel, driver]);
  });

  it('replaces the row for the same owner and pid', () => {
    f.store.trackedProcesses.add(tunnel);
    f.store.trackedProcesses.add({ ...tunnel, program: 'session-manager-plugin' });
    expect(f.store.trackedProcesses.list()).toEqual([{ ...tunnel, program: 'session-manager-plugin' }]);
  });

  it('removes one row, and removing one that is not there is a no-op', () => {
    f.store.trackedProcesses.add(tunnel);
    f.store.trackedProcesses.add(driver);
    f.store.trackedProcesses.remove(tunnel.owner, tunnel.pid);
    f.store.trackedProcesses.remove(tunnel.owner, tunnel.pid);
    f.store.trackedProcesses.remove('cloudTunnel:other', driver.pid);
    expect(f.store.trackedProcesses.list()).toEqual([driver]);
  });

  it('clears every row', () => {
    f.store.trackedProcesses.add(tunnel);
    f.store.trackedProcesses.add(driver);
    f.store.trackedProcesses.clear();
    expect(f.store.trackedProcesses.list()).toEqual([]);
  });

  it('fails once the store is closed', () => {
    f.store.close();
    expect(() => f.store.trackedProcesses.list()).toThrow(/closed/);
    expect(() => f.store.trackedProcesses.add(tunnel)).toThrow(/closed/);
  });
});

describe('sqlite store: tracked processes on disk', () => {
  const f = useStore((options, dir) => createSqliteStore(path.join(dir, 'suite.db'), options));

  it('keeps its rows across reopening, so the next start finds a killed core’s children', () => {
    f.store.trackedProcesses.add(tunnel);
    f.store.close();
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
    expect(f.store.trackedProcesses.list()).toEqual([tunnel]);
  });
});

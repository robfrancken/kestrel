import { describe, expect, it } from 'vitest';

import { STORES, useStore } from './fixtures';

// WP 5.1 PR 6 Step 6 (and WP 5.19 §3.4.1): processes the core started and may have to kill after it was killed itself,
// with the identity they had, so the next start kills a recorded pid only while it is still that process.

const DRIVER = { owner: 'driver:csv-files', pid: 4242, program: 'node', startedAt: '2026-11-02T10:00:00.000Z' };
const TUNNEL = { owner: 'cloudTunnel:prod', pid: 4243, program: 'aws', startedAt: '2026-11-02T10:00:01.000Z' };

describe.each(STORES)('%s store: tracked processes', (_name, make) => {
  const f = useStore(make);

  it('lists nothing until a process is added', () => {
    expect(f.store.trackedProcesses.list()).toEqual([]);
  });

  it('keeps each process by owner and pid, and replaces one added again', () => {
    f.store.trackedProcesses.add(DRIVER);
    f.store.trackedProcesses.add(TUNNEL);
    f.store.trackedProcesses.add({ ...DRIVER, startedAt: '2026-11-02T11:00:00.000Z' });
    expect(f.store.trackedProcesses.list()).toEqual([
      TUNNEL,
      { ...DRIVER, startedAt: '2026-11-02T11:00:00.000Z' },
    ]);
  });

  it('removes one process, and clears them all', () => {
    f.store.trackedProcesses.add(DRIVER);
    f.store.trackedProcesses.add(TUNNEL);
    f.store.trackedProcesses.remove(DRIVER.owner, DRIVER.pid);
    f.store.trackedProcesses.remove('driver:other', TUNNEL.pid);
    expect(f.store.trackedProcesses.list()).toEqual([TUNNEL]);
    f.store.trackedProcesses.clear();
    expect(f.store.trackedProcesses.list()).toEqual([]);
  });

  it('fails once the store is closed', () => {
    f.store.close();
    expect(() => f.store.trackedProcesses.list()).toThrow(/closed/);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ProcessIdentity } from '#core/jobs/identity';
import { killLeftovers, trackProcess } from '#core/jobs/tracked';
import { createMemoryStore } from '#core/store/memory';
import { recordingLogger } from '../external-drivers/fixtures';

// WP 5.1 PR 6 Step 6 (and WP 5.19 §3.4.1): a child the core started is recorded with the identity the OS gives it, and
// the next start kills a recorded pid only while it is still that process. A pid reused by another program, or gone,
// is left alone; every row goes either way.

const STARTED = new Date('2026-11-02T10:00:00.000Z');

afterEach(() => vi.restoreAllMocks());

function setup(identities: Record<number, ProcessIdentity | null>) {
  const store = createMemoryStore();
  const killed: number[] = [];
  const deps = {
    store,
    logger: recordingLogger(),
    identity: (pid: number) => Promise.resolve(identities[pid] ?? null),
    kill: (pid: number) => void killed.push(pid),
  };
  return { store, killed, deps };
}

describe('tracked processes', () => {
  it('records a child with the identity the OS gives it, and forgets it', async () => {
    const { store, deps } = setup({ 41: { program: '/usr/bin/node', startedAt: STARTED } });
    const forget = await trackProcess(deps, 'driver:csv-files', 41);
    expect(store.trackedProcesses.list()).toEqual([
      { owner: 'driver:csv-files', pid: 41, program: '/usr/bin/node', startedAt: STARTED.toISOString() },
    ]);
    forget();
    expect(store.trackedProcesses.list()).toEqual([]);
  });

  it('records nothing for a child that is already gone', async () => {
    const { store, deps } = setup({});
    await trackProcess(deps, 'driver:csv-files', 41);
    expect(store.trackedProcesses.list()).toEqual([]);
  });

  it('kills a leftover that is still the recorded process, and leaves a reused or gone pid alone', async () => {
    const { store, killed, deps } = setup({
      41: { program: '/usr/bin/node', startedAt: new Date(STARTED.getTime() + 1000) },
      42: { program: '/usr/bin/vim', startedAt: STARTED },
      43: { program: '/usr/bin/node', startedAt: new Date(STARTED.getTime() + 60_000) },
    });
    for (const pid of [41, 42, 43, 44])
      store.trackedProcesses.add({ owner: 'driver:csv-files', pid, program: 'node', startedAt: STARTED.toISOString() });
    expect(await killLeftovers(deps)).toBe(1);
    expect(killed).toEqual([41]);
    expect(store.trackedProcesses.list()).toEqual([]);
  });

  it('keeps going when one lookup fails', async () => {
    const { store, killed, deps } = setup({ 42: { program: 'node', startedAt: STARTED } });
    store.trackedProcesses.add({ owner: 'a', pid: 41, program: 'node', startedAt: STARTED.toISOString() });
    store.trackedProcesses.add({ owner: 'b', pid: 42, program: 'node', startedAt: STARTED.toISOString() });
    const identity = deps.identity;
    deps.identity = (pid) => (pid === 41 ? Promise.reject(new Error('ps failed')) : identity(pid));
    expect(await killLeftovers(deps)).toBe(1);
    expect(killed).toEqual([42]);
    expect(store.trackedProcesses.list()).toEqual([]);
  });
});

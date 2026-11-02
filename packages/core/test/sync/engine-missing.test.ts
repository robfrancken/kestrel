import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { SYNC_LIMITS } from '#core/sync/format';
import { clock, connection, id, machine, sharedFolder } from './harness';

// WP 5.20 plan §3.2.4, §3.6 and briefs/sync-plan.md change 7: what the folder can't show is never a deletion, a run that
// can't read the folder applies nothing, and a run stopped after its imports exports again next time.

async function seeded() {
  const root = sharedFolder();
  const a = machine('a', root);
  const b = machine('b', root);
  a.store.connections.save(connection(id(1), { name: 'prod' }));
  a.store.connections.save(connection(id(2), { name: 'staging' }));
  await a.run();
  await b.run();
  clock.tick();
  return { root, a, b };
}

describe('a folder that shows less than it holds', () => {
  it('a missing manifest deletes nothing', async () => {
    const { root, b } = await seeded();
    rmSync(path.join(root.path, 'manifest.json'));
    rmSync(path.join(root.path, 'connections'), { recursive: true });
    await expect(b.run()).rejects.toMatchObject({ data: { reason: 'targetMissing' } });
    expect(b.store.connections.list()).toHaveLength(2);
  });

  it('an unreadable file deletes nothing', async () => {
    const { root, b } = await seeded();
    writeFileSync(path.join(root.path, 'connections', `${id(1)}.json`), '{"version":1,"kind":');
    expect(await b.run()).toMatchObject({ imported: 0, exported: 0 });
    expect(b.store.connections.list()).toHaveLength(2);
  });

  it('a missing kind folder deletes nothing', async () => {
    const { root, b } = await seeded();
    rmSync(path.join(root.path, 'connections'), { recursive: true });
    expect(await b.run()).toMatchObject({ imported: 0 });
    expect(b.store.connections.list()).toHaveLength(2);
  });

  it('a run over 64 MiB applies nothing', async () => {
    const { root, a, b } = await seeded();
    a.store.connections.save({ ...a.store.connections.get(id(1))!, name: 'renamed' });
    await a.run();
    // Saved queries up to 1 MiB each, past the run's 64 MiB together.
    mkdirSync(path.join(root.path, 'savedQueries'), { recursive: true });
    const big = 'x'.repeat(SYNC_LIMITS.savedQueryBytes - 512);
    for (let n = 0; n <= SYNC_LIMITS.runBytes / big.length; n++)
      writeFileSync(
        path.join(root.path, 'savedQueries', `${id(5000 + n)}.json`),
        JSON.stringify({ pad: big }),
      );
    await expect(b.run()).rejects.toMatchObject({ data: { reason: 'tooLarge' } });
    expect(b.store.connections.get(id(1))?.name).toBe('prod');
  }, 60_000);
});

describe('a run stopped part way', () => {
  it('a crash between apply and export re-exports on the next run', async () => {
    const { a, b } = await seeded();
    a.store.connections.save({ ...a.store.connections.get(id(1))!, name: 'prod-a' });
    await a.run();
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(id(2))!, name: 'staging-b' });
    const stop = new AbortController();
    // Stop once the imports are in: the first broadcast is after them, and nothing has been written yet.
    const broadcast = b.deps.events.broadcast;
    b.deps.events.broadcast = (event, payload) => {
      broadcast(event, payload);
      stop.abort();
    };
    // A setting from A: importing it broadcasts settings.changed, after every import and before any write.
    a.store.settings.set('grid.fontSize', 15);
    await a.run();
    await expect(b.run(stop.signal)).rejects.toThrow();
    b.deps.events.broadcast = broadcast;
    expect(b.store.connections.get(id(1))?.name).toBe('prod-a');
    clock.tick();
    expect(await b.run()).toMatchObject({ exported: 1 });
    clock.tick();
    await a.run();
    expect(a.store.connections.get(id(2))?.name).toBe('staging-b');
  });
});

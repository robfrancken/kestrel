import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { watchSyncFolder, type SyncWatcher } from '#core/sync/watch';
import { tempDir } from './harness';

// WP 5.20 plan §3.6: non-recursive watches on the sync folder and each kind's folder, armed again after an error or
// after the folder goes away (an unmounted drive), so a folder that comes back is watched again.

let watcher: SyncWatcher | null = null;
afterEach(() => {
  watcher?.close();
  watcher = null;
});

/** Gives a new watch time to start: macOS's file events begin a moment after fs.watch returns. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 200));

/** Resolves once `count()` passes `from`, or fails after `ms`. */
async function changed(count: () => number, from: number, ms = 3000): Promise<void> {
  const started = Date.now();
  while (count() <= from) {
    if (Date.now() - started > ms) throw new Error('no change seen');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('watchSyncFolder', () => {
  it('reports a change in a kind folder', async () => {
    const root = tempDir();
    mkdirSync(path.join(root, 'connections'));
    let events = 0;
    watcher = watchSyncFolder(root, () => events++, { rearmMs: 50 });
    await settled();
    writeFileSync(path.join(root, 'connections', 'a.json'), '{}');
    await changed(() => events, 0);
  });

  it('watches a kind folder made after it started', async () => {
    const root = tempDir();
    let events = 0;
    watcher = watchSyncFolder(root, () => events++, { rearmMs: 50 });
    await settled();
    mkdirSync(path.join(root, 'groups'));
    await changed(() => events, 0);
    await settled();
    const before = events;
    writeFileSync(path.join(root, 'groups', 'g.json'), '{}');
    await changed(() => events, before);
  });

  it('re-arms after the folder disappears and comes back', async () => {
    const parent = tempDir();
    const root = path.join(parent, 'Sync');
    mkdirSync(path.join(root, 'connections'), { recursive: true });
    let events = 0;
    watcher = watchSyncFolder(root, () => events++, { rearmMs: 50 });
    await settled();
    rmSync(root, { recursive: true, force: true });
    await new Promise((resolve) => setTimeout(resolve, 200));
    mkdirSync(path.join(root, 'connections'), { recursive: true });
    // Coming back is reported, since changes in between went unseen.
    const gone = events;
    await changed(() => events, gone);
    await settled();
    const back = events;
    writeFileSync(path.join(root, 'connections', 'b.json'), '{}');
    await changed(() => events, back);
  });

  it('never makes the folder', async () => {
    const root = path.join(tempDir(), 'missing');
    watcher = watchSyncFolder(root, () => undefined, { rearmMs: 50 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(() => rmSync(root)).toThrow();
  });
});

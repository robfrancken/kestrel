import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createProjectWatcher, type ProjectWatcher } from '../../src/projects/watch';
import { debounce } from '../../src/util/debounce';

// Suite integration design §4.1: watching an open Project's folder with fs.watch, debounced.

// fs.watch batches events (FSEvents on macOS), so the window and the waits are generous.
const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

/** fs.watch on macOS misses changes made in the first moments after it starts. */
async function watchNow(watcher: ProjectWatcher, projectId: string, root: string): Promise<void> {
  watcher.watch(projectId, root);
  await settle(150);
}

describe('debounce', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls once per window however often it is triggered', () => {
    const fn = vi.fn();
    const d = debounce(250, fn);
    for (let i = 0; i < 10; i++) d.trigger();
    vi.advanceTimersByTime(249);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    d.trigger();
    vi.advanceTimersByTime(250);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('can be cancelled', () => {
    const fn = vi.fn();
    const d = debounce(250, fn);
    d.trigger();
    d.cancel();
    vi.advanceTimersByTime(500);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('createProjectWatcher', () => {
  let root: string;
  let watcher: ProjectWatcher;
  let changes: [string, string][];

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'suite-watch-'));
    mkdirSync(path.join(root, `.${brand.executableName}`));
    mkdirSync(path.join(root, '.git'));
    await settle(100); // so the set-up's own events are not reported to the watcher
    changes = [];
    watcher = createProjectWatcher((projectId, what) => changes.push([projectId, what]), {
      debounceMs: 100,
    });
  });
  afterEach(() => {
    watcher.closeAll();
    rmSync(root, { recursive: true, force: true });
  });

  it('reports a burst of writes to detected files once', async () => {
    await watchNow(watcher, 'p1', root);
    for (let i = 0; i < 10; i++) {
      writeFileSync(path.join(root, 'composer.json'), `{"n": ${i}}`);
      writeFileSync(path.join(root, '.env'), `A=${i}`);
      writeFileSync(path.join(root, '.git', 'HEAD'), `ref: refs/heads/b${i}\n`);
    }
    await settle();
    expect(changes).toEqual([['p1', 'detected']]);
  });

  it('reports project file changes as file', async () => {
    await watchNow(watcher, 'p1', root);
    writeFileSync(path.join(root, `.${brand.executableName}`, 'project.json'), '{}');
    await settle();
    expect(changes).toEqual([['p1', 'file']]);
  });

  it('ignores files detection does not read', async () => {
    await watchNow(watcher, 'p1', root);
    writeFileSync(path.join(root, 'README.md'), 'hi');
    await settle();
    expect(changes).toEqual([]);
  });

  it('notices the project folder being created later', async () => {
    rmSync(path.join(root, `.${brand.executableName}`), { recursive: true });
    await watchNow(watcher, 'p1', root);
    mkdirSync(path.join(root, `.${brand.executableName}`));
    await settle();
    changes.length = 0;
    writeFileSync(path.join(root, `.${brand.executableName}`, 'project.json'), '{}');
    await settle();
    expect(changes).toEqual([['p1', 'file']]);
  });

  it('reports a deleted root as missing without throwing', async () => {
    await watchNow(watcher, 'p1', root);
    rmSync(root, { recursive: true, force: true });
    await settle();
    expect(changes).toContainEqual(['p1', 'missing']);
  });

  it('reports a root that does not exist as missing', async () => {
    watcher.watch('p1', path.join(root, 'nope'));
    await settle();
    expect(changes).toEqual([['p1', 'missing']]);
  });

  it('stops reporting after unwatch', async () => {
    await watchNow(watcher, 'p1', root);
    watcher.unwatch('p1');
    writeFileSync(path.join(root, 'package.json'), '{}');
    await settle();
    expect(changes).toEqual([]);
    expect(watcher.watching()).toEqual([]);
  });
});

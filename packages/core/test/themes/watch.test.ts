import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { watchThemes, type ThemesWatcher } from '../../src/themes/watch';

// Theming design §5: the themes folder is watched with fs.watch, debounced per file.

// fs.watch batches events (FSEvents on macOS), so the waits are generous.
const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

let root: string;
let dir: string;
let watcher: ThemesWatcher | null;
let calls: string[];

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'suite-themes-watch-'));
  dir = path.join(root, 'themes');
  calls = [];
  watcher = null;
});
afterEach(() => {
  watcher?.close();
  rmSync(root, { recursive: true, force: true });
});

/** fs.watch on macOS misses changes made in the first moments after it starts. */
async function watch(debounceMs = 100): Promise<void> {
  watcher = watchThemes(dir, (stem) => calls.push(stem), { debounceMs });
  await settle(150);
}

describe('watchThemes', () => {
  it('creates the folder when it is missing', async () => {
    await watch();
    expect(existsSync(dir)).toBe(true);
  });

  it('reports a burst of writes to one file once', async () => {
    await watch(150);
    for (let i = 0; i < 10; i++) writeFileSync(path.join(dir, 'midnight.json'), `{"n": ${i}}`);
    await settle(600);
    expect(calls).toEqual(['midnight']);
  });

  it('reports files added, replaced and removed, each by its stem', async () => {
    await watch();
    writeFileSync(path.join(dir, 'a.json'), '{}');
    await settle();
    // An atomic save: a temp file renamed over the theme. Only the theme is reported.
    writeFileSync(path.join(dir, 'b.json.123.tmp'), '{}');
    renameSync(path.join(dir, 'b.json.123.tmp'), path.join(dir, 'b.json'));
    await settle();
    rmSync(path.join(dir, 'a.json'));
    await settle();
    expect(calls).toEqual(['a', 'b', 'a']);
  });

  it('ignores files that are not theme files', async () => {
    await watch();
    writeFileSync(path.join(dir, 'notes.txt'), 'x');
    writeFileSync(path.join(dir, '.hidden.json'), '{}');
    await settle();
    expect(calls).toEqual([]);
  });

  it('stops reporting once closed', async () => {
    await watch();
    writeFileSync(path.join(dir, 'a.json'), '{}');
    watcher?.close();
    await settle();
    expect(calls).toEqual([]);
  });

  it('keeps trying when the folder cannot be created, without throwing', async () => {
    writeFileSync(path.join(root, 'blocker'), 'x');
    dir = path.join(root, 'blocker', 'themes');
    await watch();
    expect(calls).toEqual([]);
  });
});

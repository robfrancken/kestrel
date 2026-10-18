import { createHash } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createHashCache } from '#core/files/hash-cache';

// Database 1.x §6.3: hashes are cached by (path, size, mtime, inode), so a stat costs one stat per unchanged file.

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'suite-hashes-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const when = new Date('2026-01-02T03:04:05Z');

describe('createHashCache', () => {
  it('hashes the bytes, and re-hashes only when size, mtime or inode change', async () => {
    const cache = createHashCache();
    const file = path.join(root, 'a.sql');
    writeFileSync(file, 'one');
    utimesSync(file, when, when);
    expect(await cache.hash(file, statSync(file))).toBe(sha256('one'));

    // Same size, same mtime, same inode: the cached hash (proof it wasn't read again).
    writeFileSync(file, 'two');
    utimesSync(file, when, when);
    expect(await cache.hash(file, statSync(file))).toBe(sha256('one'));

    // A new mtime.
    utimesSync(file, when, new Date(when.getTime() + 1000));
    expect(await cache.hash(file, statSync(file))).toBe(sha256('two'));

    // A new size.
    writeFileSync(file, 'three');
    expect(await cache.hash(file, statSync(file))).toBe(sha256('three'));

    // A new inode (a save by rename), same size and mtime as cached.
    const before = statSync(file);
    const other = path.join(root, 'b.sql');
    writeFileSync(other, 'THREE');
    utimesSync(other, before.atime, before.mtime);
    renameSync(other, file);
    expect(await cache.hash(file, statSync(file))).toBe(sha256('THREE'));
  });

  it('remembers a hash it is given, and forgets one', async () => {
    const cache = createHashCache();
    const file = path.join(root, 'a.sql');
    writeFileSync(file, 'real');
    const info = statSync(file);
    cache.remember(file, info, 'f'.repeat(64));
    expect(await cache.hash(file, info)).toBe('f'.repeat(64));
    cache.forget(file);
    expect(await cache.hash(file, info)).toBe(sha256('real'));
  });
});

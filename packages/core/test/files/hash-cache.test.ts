import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SQL_FILE_MAX_BYTES } from '@suite/contracts';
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
    expect((await cache.hash(file, statSync(file))).hash).toBe(sha256('one'));

    // Same size, same mtime, same inode: the cached hash (proof it wasn't read again).
    writeFileSync(file, 'two');
    utimesSync(file, when, when);
    expect((await cache.hash(file, statSync(file))).hash).toBe(sha256('one'));

    // A new mtime.
    utimesSync(file, when, new Date(when.getTime() + 1000));
    expect((await cache.hash(file, statSync(file))).hash).toBe(sha256('two'));

    // A new size.
    writeFileSync(file, 'three');
    expect((await cache.hash(file, statSync(file))).hash).toBe(sha256('three'));

    // A new inode (a save by rename), same size and mtime as cached.
    const before = statSync(file);
    const other = path.join(root, 'b.sql');
    writeFileSync(other, 'THREE');
    utimesSync(other, before.atime, before.mtime);
    renameSync(other, file);
    expect((await cache.hash(file, statSync(file))).hash).toBe(sha256('THREE'));
  });

  it('remembers a hash it is given, and forgets one', async () => {
    const cache = createHashCache();
    const file = path.join(root, 'a.sql');
    writeFileSync(file, 'real');
    const info = statSync(file);
    cache.remember(file, info, 'f'.repeat(64));
    expect((await cache.hash(file, info)).hash).toBe('f'.repeat(64));
    cache.forget(file);
    expect((await cache.hash(file, info)).hash).toBe(sha256('real'));
  });

  it('returns the information of the file it read: the open handle’s', async () => {
    const cache = createHashCache();
    const file = path.join(root, 'a.sql');
    writeFileSync(file, 'old');
    const stale = statSync(file);
    // Replaced between the stat and the hash: the hash and its information are both the new file's.
    const other = path.join(root, 'b.sql');
    writeFileSync(other, 'newer');
    renameSync(other, file);
    const hashed = await cache.hash(file, { ...stale, ino: stale.ino + 1 });
    expect(hashed.hash).toBe(sha256('newer'));
    expect(hashed.info.size).toBe(5);
    expect(hashed.info.ino).toBe(statSync(file).ino);
  });

  it('refuses something other than a file, found on the open handle', async () => {
    const cache = createHashCache();
    const folder = path.join(root, 'folder.sql');
    mkdirSync(folder);
    await expect(cache.hash(folder, statSync(folder))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notAFile' },
    });
  });

  it('never reads a file over SQL_FILE_MAX_BYTES: its hash is one of its size, mtime and inode', async () => {
    const cache = createHashCache();
    const file = path.join(root, 'big.sql');
    writeFileSync(file, '');
    truncateSync(file, SQL_FILE_MAX_BYTES + 1);
    utimesSync(file, when, when);
    const first = await cache.hash(file, statSync(file));
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.hash).not.toBe(
      createHash('sha256')
        .update(Buffer.alloc(SQL_FILE_MAX_BYTES + 1))
        .digest('hex'),
    );
    // Stable while the file is; another once it changes.
    expect((await cache.hash(file, statSync(file))).hash).toBe(first.hash);
    utimesSync(file, when, new Date(when.getTime() + 1000));
    expect((await cache.hash(file, statSync(file))).hash).not.toBe(first.hash);
    // A file that grew past the cap after its stat is caught on the open handle.
    const grew = path.join(root, 'grew.sql');
    writeFileSync(grew, 'x');
    const small = statSync(grew);
    truncateSync(grew, SQL_FILE_MAX_BYTES + 1);
    const late = await cache.hash(grew, { ...small, ino: small.ino + 1 });
    expect(late.info.size).toBe(SQL_FILE_MAX_BYTES + 1);
    expect(late.hash).not.toBe(sha256('x'));
  });
});

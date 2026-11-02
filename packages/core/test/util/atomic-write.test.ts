import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { isSuiteError, suiteError } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { writeAtomically } from '#core/util/atomic-write';

// Database 1.x §6.3: one atomic write for SQL files, Projects, the code applet's shared files, themes and the exports.

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-atomic-')));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Creates a symlink, or skips the test where the OS refuses (Windows without the privilege). */
function symlinkOrSkip(target: string, at: string, skip: (note: string) => void): void {
  try {
    symlinkSync(target, at);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') skip('symlinks need a privilege here');
    else throw error;
  }
}

const posix = process.platform !== 'win32';

describe('writeAtomically', () => {
  it('writes text as UTF-8 and bytes as they are', async () => {
    const text = path.join(root, 'a.txt');
    await writeAtomically(text, 'héllo\n');
    expect(readFileSync(text, 'utf8')).toBe('héllo\n');

    const bytes = path.join(root, 'b.bin');
    await writeAtomically(bytes, new Uint8Array([0xff, 0xfe, 0x41, 0x00]));
    expect([...readFileSync(bytes)]).toEqual([0xff, 0xfe, 0x41, 0x00]);
    expect(readdirSync(root).sort()).toEqual(['a.txt', 'b.bin']);
  });

  it.runIf(posix)("keeps the existing file's mode, and gives a new file the mode asked for", async () => {
    const existing = path.join(root, 'kept.sql');
    writeFileSync(existing, 'old');
    chmodSync(existing, 0o640);
    await writeAtomically(existing, 'new');
    expect(statSync(existing).mode & 0o777).toBe(0o640);
    expect(readFileSync(existing, 'utf8')).toBe('new');

    const fresh = path.join(root, 'fresh.sql');
    await writeAtomically(fresh, 'x', { mode: 0o600 });
    expect(statSync(fresh).mode & 0o777).toBe(0o600);
  });

  it('replaces a symlink by default, and leaves its target alone', async ({ skip }) => {
    mkdirSync(path.join(root, 'real'));
    const target = path.join(root, 'real', 'project.json');
    writeFileSync(target, 'theirs');
    const link = path.join(root, 'project.json');
    symlinkOrSkip(target, link, skip);

    await writeAtomically(link, 'mine');

    expect(lstatSync(link).isSymbolicLink()).toBe(false);
    expect(readFileSync(link, 'utf8')).toBe('mine');
    expect(readFileSync(target, 'utf8')).toBe('theirs');
    expect(readdirSync(path.join(root, 'real'))).toEqual(['project.json']);
  });

  it('with followLinks, writes through a symlink: the target changes and the link stays a link', async ({
    skip,
  }) => {
    mkdirSync(path.join(root, 'real'));
    const target = path.join(root, 'real', 'orders.sql');
    writeFileSync(target, 'old');
    const link = path.join(root, 'orders.sql');
    symlinkOrSkip(target, link, skip);

    await writeAtomically(link, 'new', { followLinks: true });

    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('new');
    // The temp file went next to the real file, and is gone.
    expect(readdirSync(path.join(root, 'real'))).toEqual(['orders.sql']);
    expect(readdirSync(root).sort()).toEqual(['orders.sql', 'real']);
  });

  // Windows: the read-only attribute (and an ACL denial) is EPERM there, reported as EACCES (ROB-90).
  it.runIf(process.getuid?.() !== 0)('refuses a read-only file, and leaves it as it was', async () => {
    const file = path.join(root, 'locked.sql');
    writeFileSync(file, 'old');
    chmodSync(file, 0o444);
    try {
      await expect(writeAtomically(file, 'new', { what: 'locked.sql' })).rejects.toMatchObject({
        code: 'IO_ERROR',
        message: 'locked.sql could not be written (EACCES)',
        data: { code: 'EACCES' },
      });
      expect(readFileSync(file, 'utf8')).toBe('old');
      expect(readdirSync(root)).toEqual(['locked.sql']);
    } finally {
      chmodSync(file, 0o644);
    }
  });

  it.runIf(posix && process.getuid?.() !== 0)(
    "keeps the file's permissions but never its setuid or setgid bit (ROB-90)",
    async () => {
      const file = path.join(root, 'tool.sql');
      writeFileSync(file, 'old');
      chmodSync(file, 0o4750);
      await writeAtomically(file, 'new');
      expect(statSync(file).mode & 0o7777).toBe(0o750);
    },
  );

  it('checks again before the rename: what beforeRename throws fails the write and removes the temp file', async () => {
    const file = path.join(root, 'orders.sql');
    writeFileSync(file, 'old');
    let seen: string[] = [];
    const error = await writeAtomically(file, 'new', {
      beforeRename: () => {
        seen = readdirSync(root);
        return Promise.reject(new Error('folder changed'));
      },
    }).catch((caught: unknown) => caught);
    // A plain error becomes IO_ERROR; the temp file existed when it ran, and is gone.
    expect(error).toMatchObject({ code: 'IO_ERROR' });
    expect(seen).toHaveLength(2);
    expect(readFileSync(file, 'utf8')).toBe('old');
    expect(readdirSync(root)).toEqual(['orders.sql']);
    await expect(
      writeAtomically(file, 'new', {
        beforeRename: () => Promise.reject(suiteError('INVALID_INPUT', 'moved', { data: { reason: 'x' } })),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'x' } });
    expect(readdirSync(root)).toEqual(['orders.sql']);
  });

  it('removes the temp file when the rename fails, and reports the error code', async () => {
    const folder = path.join(root, 'taken');
    mkdirSync(folder);
    const error = await writeAtomically(folder, 'x', { what: 'The SQL file' }).catch(
      (caught: unknown) => caught,
    );
    expect(isSuiteError(error)).toBe(true);
    const failure = error as { code: string; message: string; data?: { code?: string } };
    expect(failure.code).toBe('IO_ERROR');
    expect(failure.message).toMatch(/^The SQL file could not be written \(E[A-Z]+\)$/);
    expect(failure.data?.code).toMatch(/^E[A-Z]+$/);
    expect(readdirSync(root)).toEqual(['taken']);
  });

  // WP 5.20 (review of #495, item 5): sync's files are 0600 after every write, whatever mode they had.
  it.runIf(process.platform !== 'win32')(
    'with keepMode false, the new file gets mode, not the old one',
    async () => {
      const file = path.join(root, 'sync.json');
      writeFileSync(file, 'old');
      chmodSync(file, 0o644);
      await writeAtomically(file, 'new', { mode: 0o600, keepMode: false });
      expect(statSync(file).mode & 0o777).toBe(0o600);
      await writeAtomically(file, 'again', { mode: 0o600 });
      expect(statSync(file).mode & 0o777).toBe(0o600);
    },
  );

  it('names the file as asked, and says "The file" otherwise', async () => {
    const missing = path.join(root, 'no-such-folder', 'a.txt');
    await expect(writeAtomically(missing, 'x')).rejects.toMatchObject({
      code: 'IO_ERROR',
      message: 'The file could not be written (ENOENT)',
      data: { code: 'ENOENT' },
    });
  });
});

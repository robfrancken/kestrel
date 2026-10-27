import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  copySourceFile,
  readInWorker,
  readSourceFile,
  SETTINGS_FILE_MAX_BYTES,
} from '#core/importers/source-file';
import { tempDir } from './helpers';

// Reading other apps' files (ROB-129): off the core's threadpool, regular files only, with a size and a time limit.

const posix = process.platform !== 'win32';

function fifo(): string {
  const file = path.join(tempDir(), 'pipe');
  execFileSync('mkfifo', [file]);
  return file;
}

/** A read whose open(2) never returns, as one macOS holds for a permission answer: a FIFO opened blocking. */
const stuckRead = (file: string, deadlineMs: number) =>
  readInWorker({ file, flags: constants.O_RDONLY, maxBytes: 1024, copyTo: null }, deadlineMs);

/**
 * Lets the reader blocked on `file` go: opening a FIFO's write end ends the open waiting on its read end. On a loaded
 * machine the reader's thread may not have reached its open(2) yet, past the deadline, and a write end with no reader
 * is ENXIO: it tries again until the reader is there.
 */
async function release(file: string): Promise<void> {
  const until = Date.now() + 10_000;
  for (;;) {
    try {
      closeSync(openSync(file, constants.O_WRONLY | constants.O_NONBLOCK));
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENXIO' || Date.now() > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

describe('readSourceFile', () => {
  it('returns the bytes of a regular file', async () => {
    const file = path.join(tempDir(), 'Connections.plist');
    writeFileSync(file, '<plist/>');
    expect((await readSourceFile(file)).toString()).toBe('<plist/>');
  });

  it('rejects NOT_FOUND for a missing file and for a folder', async () => {
    await expect(readSourceFile(path.join(tempDir(), 'missing.json'))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(readSourceFile(tempDir())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it.skipIf(!posix)('refuses a FIFO at once, without waiting for a writer', async () => {
    const started = Date.now();
    await expect(readSourceFile(fifo())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('refuses a file over the size limit without reading it', async () => {
    const file = path.join(tempDir(), 'data-sources.json');
    writeFileSync(file, '');
    truncateSync(file, SETTINGS_FILE_MAX_BYTES + 1);
    await expect(readSourceFile(file)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('copySourceFile', () => {
  it('copies a file into a new file', async () => {
    const dir = tempDir();
    const from = path.join(dir, 'app.db');
    writeFileSync(from, Buffer.alloc(3 * 1024 * 1024, 7));
    await copySourceFile(from, path.join(dir, 'copy.db'), 4 * 1024 * 1024);
    expect(readFileSync(path.join(dir, 'copy.db')).equals(readFileSync(from))).toBe(true);
  });

  it('refuses a file over its limit', async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, 'app.db'), Buffer.alloc(2048));
    await expect(
      copySourceFile(path.join(dir, 'app.db'), path.join(dir, 'copy.db'), 1024),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe.skipIf(!posix)('a read that never returns', () => {
  it('times out at its deadline, and the same file is refused at once while its thread is still stuck', async () => {
    const file = fifo();
    try {
      const started = Date.now();
      await expect(stuckRead(file, 200)).rejects.toMatchObject({ code: 'TIMEOUT' });
      expect(Date.now() - started).toBeLessThan(2000);

      const again = Date.now();
      await expect(readSourceFile(file)).rejects.toMatchObject({ code: 'TIMEOUT' });
      expect(Date.now() - again).toBeLessThan(100);
    } finally {
      await release(file);
    }
  });
});

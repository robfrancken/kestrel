import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SQL_FILE_MAX_BYTES } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSqlFileGrants } from '#core/files/grants';
import { createHashCache } from '#core/files/hash-cache';
import { readSqlFile } from '#core/files/read';
import type { CorePaths } from '#core/services';
import { createMemoryStore } from '#core/store/memory';

// Database 1.x §6.3: reading a SQL file — regular files only, 5 MB, text in UTF-8 or UTF-16, never {brand}'s own.

let root: string;
let paths: CorePaths;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-read-')));
  paths = {
    dataDir: path.join(root, 'data'),
    tempDir: path.join(root, 'temp'),
    logsDir: path.join(root, 'logs'),
  };
  for (const dir of [paths.dataDir, paths.tempDir, paths.logsDir]) mkdirSync(dir);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Reads a file the user chose (grants.test.ts covers the grants). */
async function read(file: string) {
  const grants = createSqlFileGrants({ store: createMemoryStore() });
  await grants.grant([file]);
  return readSqlFile(file, { paths, hashes: createHashCache(), grants });
}
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const posix = process.platform !== 'win32';

describe('readSqlFile', () => {
  it('returns the text with \\n, its encoding, line endings and version', async () => {
    const file = path.join(root, 'orders.sql');
    const raw = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('select 1;\r\nselect 2;\r\n')]);
    writeFileSync(file, raw);
    const info = statSync(file);
    expect(await read(file)).toEqual({
      path: file,
      text: 'select 1;\nselect 2;\n',
      encoding: 'utf8bom',
      eol: 'crlf',
      hash: sha256(raw),
      size: raw.length,
      modifiedAt: info.mtime.toISOString(),
    });
  });

  it('refuses a file over 5 MB as tooLarge, pointing at Run SQL file', async () => {
    const file = path.join(root, 'big.sql');
    writeFileSync(file, Buffer.alloc(SQL_FILE_MAX_BYTES + 1, 0x61));
    await expect(read(file)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'tooLarge' },
      hint: 'Use File → Run SQL file… for files this large',
    });
    writeFileSync(file, Buffer.alloc(SQL_FILE_MAX_BYTES, 0x61));
    await expect(read(file)).resolves.toMatchObject({ size: SQL_FILE_MAX_BYTES });
  });

  it('refuses a folder as notAFile', async () => {
    mkdirSync(path.join(root, 'folder.sql'));
    await expect(read(path.join(root, 'folder.sql'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notAFile' },
    });
  });

  it.runIf(posix)('refuses a FIFO as notAFile without waiting for a writer', async () => {
    const fifo = path.join(root, 'pipe.sql');
    execFileSync('mkfifo', [fifo]);
    await expect(read(fifo)).rejects.toMatchObject({ data: { reason: 'notAFile' } });
  });

  it('refuses binary content and other encodings with their reason', async () => {
    writeFileSync(path.join(root, 'nul.sql'), Buffer.from([0x73, 0x00, 0x71]));
    await expect(read(path.join(root, 'nul.sql'))).rejects.toMatchObject({ data: { reason: 'binary' } });
    writeFileSync(path.join(root, 'latin1.sql'), Buffer.from('café', 'latin1'));
    await expect(read(path.join(root, 'latin1.sql'))).rejects.toMatchObject({ data: { reason: 'encoding' } });
  });

  it('reports a missing file as NOT_FOUND', async () => {
    await expect(read(path.join(root, 'gone.sql'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it.runIf(posix && process.getuid?.() !== 0)(
    'reports an unreadable file as IO_ERROR with its code',
    async () => {
      const file = path.join(root, 'locked.sql');
      writeFileSync(file, 'secret text');
      chmodSync(file, 0o000);
      const error = await read(file).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code: 'IO_ERROR', data: { code: 'EACCES' } });
      expect(JSON.stringify(error)).not.toContain('secret text');
    },
  );

  it("returns a symlink's own path and reads its target", async ({ skip }) => {
    const target = path.join(root, 'real.sql');
    writeFileSync(target, 'select 1;\n');
    const link = path.join(root, 'link.sql');
    try {
      symlinkSync(target, link);
    } catch {
      skip('symlinks need a privilege here');
    }
    expect(await read(link)).toMatchObject({ path: link, text: 'select 1;\n' });
  });

  it('refuses a file in the data folder as appData, also through a symlink', async () => {
    // A .sql file, so it is granted and gets past the text check to the folder check (a path no grant fits stops there).
    const inside = path.join(paths.dataDir, 'app.sql');
    writeFileSync(inside, 'x');
    await expect(read(inside)).rejects.toMatchObject({ data: { reason: 'appData' } });
    try {
      symlinkSync(inside, path.join(root, 'innocent.sql'));
    } catch {
      return;
    }
    await expect(read(path.join(root, 'innocent.sql'))).rejects.toMatchObject({
      data: { reason: 'appData' },
    });
  });
});

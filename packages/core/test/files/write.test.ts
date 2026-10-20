import { createHash } from 'node:crypto';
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
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SQL_FILE_MAX_BYTES } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSqlFiles, type SqlFiles } from '#core/files';
import { silentLogger } from '#core/server/logger';
import type { CorePaths } from '#core/services';
import { createMemoryStore } from '#core/store/memory';

// Database 1.x §6.3: writing a SQL file never replaces a version the tab didn't read, keeps the file's mode,
// encoding and line endings, and goes through symlinks.

let root: string;
let paths: CorePaths;
let files: SqlFiles;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-write-')));
  paths = {
    dataDir: path.join(root, 'data'),
    tempDir: path.join(root, 'temp'),
    logsDir: path.join(root, 'logs'),
  };
  for (const dir of [paths.dataDir, paths.tempDir, paths.logsDir]) mkdirSync(dir);
  mkdirSync(path.join(root, 'work'));
  // The user chose every file these cases touch (grants.test.ts covers the grants).
  const chosen = createSqlFiles({ paths, logger: silentLogger, store: createMemoryStore() });
  files = {
    ...chosen,
    read: async (file) => (await chosen.grant([file]), chosen.read(file)),
    write: async (params) => (await chosen.grant([params.path]), chosen.write(params)),
    stat: async (list) => (await chosen.grant(list), chosen.stat(list)),
  };
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const work = (name: string) => path.join(root, 'work', name);
const posix = process.platform !== 'win32';

describe('sqlFiles write', () => {
  it('writes over the version it was given, in the file’s encoding and line endings', async () => {
    const file = work('orders.sql');
    const raw = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a\r\nb\r\n', 'utf16le')]);
    writeFileSync(file, raw);
    const read = await files.read(file);
    expect(read).toMatchObject({ encoding: 'utf16le', eol: 'crlf', text: 'a\nb\n' });

    const result = await files.write({ ...read, text: 'a\nb\nc\n', expect: { hash: read.hash } });
    const written = readFileSync(file);
    expect(
      written.equals(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a\r\nb\r\nc\r\n', 'utf16le')])),
    ).toBe(true);
    expect(result).toEqual({
      status: 'written',
      hash: sha256(written),
      size: written.length,
      modifiedAt: statSync(file).mtime.toISOString(),
    });
    expect(readdirSync(path.join(root, 'work'))).toEqual(['orders.sql']);
  });

  it('returns changed with the current version, and writes nothing, when the file changed since', async () => {
    const file = work('orders.sql');
    writeFileSync(file, 'mine\n');
    const read = await files.read(file);
    writeFileSync(file, 'theirs, longer\n');
    const result = await files.write({ ...read, text: 'mine, edited\n', expect: { hash: read.hash } });
    expect(result).toEqual({
      status: 'changed',
      current: {
        hash: sha256('theirs, longer\n'),
        size: 15,
        modifiedAt: statSync(file).mtime.toISOString(),
      },
    });
    expect(readFileSync(file, 'utf8')).toBe('theirs, longer\n');
  });

  it('returns changed with current null when the file is gone, and creates nothing', async () => {
    const file = work('orders.sql');
    writeFileSync(file, 'mine\n');
    const read = await files.read(file);
    rmSync(file);
    expect(await files.write({ ...read, text: 'x', expect: { hash: read.hash } })).toEqual({
      status: 'changed',
      current: null,
    });
    expect(readdirSync(path.join(root, 'work'))).toEqual([]);
  });

  it('reports a file that grew past SQL_FILE_MAX_BYTES as changed, without reading it', async () => {
    const file = work('orders.sql');
    writeFileSync(file, 'mine\n');
    const read = await files.read(file);
    truncateSync(file, SQL_FILE_MAX_BYTES + 1);
    const result = await files.write({ ...read, text: 'x', expect: { hash: read.hash } });
    expect(result).toMatchObject({ status: 'changed', current: { size: SQL_FILE_MAX_BYTES + 1 } });
    const [stat] = await files.stat([file]);
    expect(stat).toMatchObject({ exists: true, size: SQL_FILE_MAX_BYTES + 1 });
    expect(stat).not.toMatchObject({ hash: read.hash });
  });

  it('refuses text that would be over SQL_FILE_MAX_BYTES, and writes nothing', async () => {
    const file = work('big.sql');
    // Two bytes a character in UTF-16: under the cap as text, over it on disk.
    const text = 'a'.repeat(SQL_FILE_MAX_BYTES / 2 + 1);
    await expect(
      files.write({ path: file, text, encoding: 'utf16le', eol: 'lf', expect: 'new' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'tooLarge' } });
    expect(readdirSync(path.join(root, 'work'))).toEqual([]);
  });

  it("'new' creates a file and refuses one that exists", async () => {
    const file = work('new.sql');
    const created = await files.write({
      path: file,
      text: 'select 1;\n',
      encoding: 'utf8',
      eol: 'lf',
      expect: 'new',
    });
    expect(created).toMatchObject({ status: 'written', hash: sha256('select 1;\n') });
    const again = await files.write({
      path: file,
      text: 'other',
      encoding: 'utf8',
      eol: 'lf',
      expect: 'new',
    });
    expect(again).toEqual({
      status: 'exists',
      current: { hash: sha256('select 1;\n'), size: 10, modifiedAt: statSync(file).mtime.toISOString() },
    });
    expect(readFileSync(file, 'utf8')).toBe('select 1;\n');
  });

  it("'any' replaces whatever is there", async () => {
    const file = work('a.sql');
    writeFileSync(file, 'theirs');
    await expect(
      files.write({ path: file, text: 'x\ny', encoding: 'utf8', eol: 'crlf', expect: 'any' }),
    ).resolves.toMatchObject({ status: 'written' });
    expect(readFileSync(file, 'utf8')).toBe('x\r\ny');
  });

  it('writes through a symlink: the link stays, the target changes', async ({ skip }) => {
    const target = work('target.sql');
    writeFileSync(target, 'old');
    const link = path.join(root, 'link.sql');
    try {
      symlinkSync(target, link);
    } catch {
      skip('symlinks need a privilege here');
    }
    const read = await files.read(link);
    expect(read.path).toBe(link);
    await files.write({ ...read, text: 'new', expect: { hash: read.hash } });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('new');
  });

  it.runIf(posix)("keeps the file's mode", async () => {
    const file = work('mode.sql');
    writeFileSync(file, 'old');
    chmodSync(file, 0o640);
    const read = await files.read(file);
    await files.write({ ...read, text: 'new', expect: { hash: read.hash } });
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });

  it('refuses paths in the data folder as appData and writes nothing there', async () => {
    const file = path.join(paths.dataDir, 'x.sql');
    await expect(
      files.write({ path: file, text: 'x', encoding: 'utf8', eol: 'lf', expect: 'any' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'appData' } });
    expect(readdirSync(paths.dataDir)).toEqual([]);
  });

  it('refuses a folder as notAFile', async () => {
    mkdirSync(work('folder.sql'));
    await expect(
      files.write({ path: work('folder.sql'), text: 'x', encoding: 'utf8', eol: 'lf', expect: 'any' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notAFile' } });
  });

  it.runIf(posix && process.getuid?.() !== 0)('fails with IO_ERROR on a read-only file (§6.5)', async () => {
    const file = work('locked.sql');
    writeFileSync(file, 'old');
    chmodSync(file, 0o444);
    const read = await files.read(file);
    await expect(files.write({ ...read, text: 'new', expect: { hash: read.hash } })).rejects.toMatchObject({
      code: 'IO_ERROR',
      data: { code: 'EACCES' },
    });
    expect(readFileSync(file, 'utf8')).toBe('old');
    expect(readdirSync(path.join(root, 'work'))).toEqual(['locked.sql']);
  });

  it.runIf(posix && process.getuid?.() !== 0)(
    'fails with IO_ERROR and the code in a read-only folder, leaving no temp file',
    async () => {
      const folder = work('locked');
      mkdirSync(folder);
      const file = path.join(folder, 'a.sql');
      writeFileSync(file, 'old');
      const read = await files.read(file);
      chmodSync(folder, 0o500);
      try {
        await expect(
          files.write({ ...read, text: 'new', expect: { hash: read.hash } }),
        ).rejects.toMatchObject({
          code: 'IO_ERROR',
          data: { code: 'EACCES' },
        });
        expect(readdirSync(folder)).toEqual(['a.sql']);
        expect(readFileSync(file, 'utf8')).toBe('old');
      } finally {
        chmodSync(folder, 0o700);
      }
    },
  );
});

describe('sqlFiles stat', () => {
  it('reports existing and missing files, in order', async () => {
    writeFileSync(work('a.sql'), 'a');
    mkdirSync(work('folder.sql'));
    const list = await files.stat([
      work('a.sql'),
      work('gone.sql'),
      work('folder.sql'),
      path.join(paths.dataDir, 'x'),
    ]);
    expect(list).toEqual([
      {
        path: work('a.sql'),
        exists: true,
        hash: sha256('a'),
        size: 1,
        modifiedAt: statSync(work('a.sql')).mtime.toISOString(),
      },
      { path: work('gone.sql'), exists: false },
      // A folder in its place, and a path the core refuses, are no file to the tab.
      { path: work('folder.sql'), exists: false },
      { path: path.join(paths.dataDir, 'x'), exists: false },
    ]);
  });

  it('stats 100 paths in one call', async () => {
    const many = Array.from({ length: 100 }, (_, index) => work(`f${index}.sql`));
    for (const file of many.slice(0, 50)) writeFileSync(file, file);
    const list = await files.stat(many);
    expect(list.filter((entry) => entry.exists)).toHaveLength(50);
    expect(list.map((entry) => entry.path)).toEqual(many);
  });

  it('sees a change made after a read', async () => {
    const file = work('a.sql');
    writeFileSync(file, 'one');
    const read = await files.read(file);
    writeFileSync(file, 'three');
    const [stat] = await files.stat([file]);
    expect(stat).toMatchObject({ exists: true, size: 5, hash: sha256('three') });
    expect(stat).not.toMatchObject({ hash: read.hash });
  });
});

describe('sqlFiles paths', () => {
  it('refuses a relative path in every method', async () => {
    const relative = path.join('work', 'a.sql');
    const refused = { code: 'INVALID_INPUT', message: 'The file path must be absolute' };
    await expect(files.read(relative)).rejects.toMatchObject(refused);
    await expect(
      files.write({ path: relative, text: 'x', encoding: 'utf8', eol: 'lf', expect: 'any' }),
    ).rejects.toMatchObject(refused);
    await expect(files.stat([work('a.sql'), relative])).rejects.toMatchObject(refused);
  });
});

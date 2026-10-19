import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SQL_FILE_MAX_BYTES, SQL_FILE_STAT_MAX } from '@suite/contracts';
import { afterAll, expect } from 'vitest';

import { contract } from './_harness';

// sqlFiles.* (database 1.x §6.2). Owner: WP 10.4. Every case starts from files it writes with expect 'new', so it runs
// on both targets: the mock keeps its files in memory under the same paths. The cases that need bytes on a real disk
// (a folder, binary content, other encodings, the size cap, a deleted file, the data folder) run on the core only:
// the mock reads no files. The core touches only files the user chose in main's dialogs (ROB-89), so each case
// chooses its files first (`chooseFiles`, main's grant over the parent port; nothing on the mock).

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-sql-'));
  dirs.push(dir);
  return dir;
}

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const utf8 = { encoding: 'utf8', eol: 'lf' } as const;

contract('sqlFiles', ({ test }) => {
  test('creates a file with expect new, and reads it back', async ({ core, chooseFiles }) => {
    const file = path.join(folder(), 'orders.sql');
    await chooseFiles([file]);
    const written = await core.sqlFiles.write({ path: file, text: 'select 1;\n', ...utf8, expect: 'new' });
    expect(written).toMatchObject({ status: 'written', hash: sha256('select 1;\n'), size: 10 });
    const read = await core.sqlFiles.read({ path: file });
    expect(read).toEqual({
      path: file,
      text: 'select 1;\n',
      encoding: 'utf8',
      eol: 'lf',
      hash: sha256('select 1;\n'),
      size: 10,
      modifiedAt: written.status === 'written' ? written.modifiedAt : '',
    });
  });

  test('keeps each encoding and line ending', async ({ core, chooseFiles }) => {
    const dir = folder();
    for (const encoding of ['utf8', 'utf8bom', 'utf16le', 'utf16be'] as const)
      for (const eol of ['lf', 'crlf'] as const) {
        const file = path.join(dir, `${encoding}-${eol}.sql`);
        await chooseFiles([file]);
        await core.sqlFiles.write({ path: file, text: 'a\nb ✓\n', encoding, eol, expect: 'new' });
        expect(await core.sqlFiles.read({ path: file })).toMatchObject({ text: 'a\nb ✓\n', encoding, eol });
      }
    const bom = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('a\r\n', 'utf16le').swap16()]);
    const file = path.join(dir, 'be.sql');
    await chooseFiles([file]);
    expect(
      await core.sqlFiles.write({ path: file, text: 'a\n', encoding: 'utf16be', eol: 'crlf', expect: 'new' }),
    ).toMatchObject({ hash: sha256(bom), size: bom.length });
  });

  test('writes over the version it was given, and reports changed over any other', async ({
    core,
    chooseFiles,
  }) => {
    const file = path.join(folder(), 'orders.sql');
    await chooseFiles([file]);
    const first = await core.sqlFiles.write({ path: file, text: 'one\n', ...utf8, expect: 'new' });
    if (first.status !== 'written') throw new Error('not written');
    const second = await core.sqlFiles.write({
      path: file,
      text: 'two\n',
      ...utf8,
      expect: { hash: first.hash },
    });
    expect(second).toMatchObject({ status: 'written', hash: sha256('two\n') });
    if (second.status !== 'written') return;
    // A tab still holding the first version meets the second.
    expect(
      await core.sqlFiles.write({ path: file, text: 'mine\n', ...utf8, expect: { hash: first.hash } }),
    ).toEqual({
      status: 'changed',
      current: { hash: second.hash, size: second.size, modifiedAt: second.modifiedAt },
    });
    expect((await core.sqlFiles.read({ path: file })).text).toBe('two\n');
  });

  test("'new' over a file reports exists; 'any' replaces it", async ({ core, chooseFiles }) => {
    const file = path.join(folder(), 'orders.sql');
    await chooseFiles([file]);
    const first = await core.sqlFiles.write({ path: file, text: 'one\n', ...utf8, expect: 'new' });
    if (first.status !== 'written') throw new Error('not written');
    expect(await core.sqlFiles.write({ path: file, text: 'two\n', ...utf8, expect: 'new' })).toEqual({
      status: 'exists',
      current: { hash: first.hash, size: first.size, modifiedAt: first.modifiedAt },
    });
    expect(await core.sqlFiles.write({ path: file, text: 'two\n', ...utf8, expect: 'any' })).toMatchObject({
      status: 'written',
      hash: sha256('two\n'),
    });
  });

  test('stats existing and missing files in order, and at most 100 paths', async ({ core, chooseFiles }) => {
    const dir = folder();
    const there = path.join(dir, 'there.sql');
    await chooseFiles([there]);
    const written = await core.sqlFiles.write({ path: there, text: 'x', ...utf8, expect: 'new' });
    if (written.status !== 'written') throw new Error('not written');
    const gone = path.join(dir, 'gone.sql');
    expect(await core.sqlFiles.stat({ paths: [there, gone] })).toEqual([
      { path: there, exists: true, hash: written.hash, size: written.size, modifiedAt: written.modifiedAt },
      { path: gone, exists: false },
    ]);
    const many = Array.from({ length: SQL_FILE_STAT_MAX }, (_, index) => path.join(dir, `f${index}.sql`));
    expect(await core.sqlFiles.stat({ paths: many })).toHaveLength(SQL_FILE_STAT_MAX);
    await expect(core.sqlFiles.stat({ paths: [...many, gone] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test('refuses text that would be over the size cap, and writes nothing', async ({ core, chooseFiles }) => {
    const file = path.join(folder(), 'big.sql');
    await chooseFiles([file]);
    await expect(
      core.sqlFiles.write({ path: file, text: 'a'.repeat(SQL_FILE_MAX_BYTES + 1), ...utf8, expect: 'new' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'tooLarge' } });
    await expect(core.sqlFiles.read({ path: file })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('reports a missing file as NOT_FOUND', async ({ core, chooseFiles }) => {
    const file = path.join(folder(), 'gone.sql');
    await chooseFiles([file]);
    await expect(core.sqlFiles.read({ path: file })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('reports a deleted file as changed with current null (core: real files)', async ({
    core,
    target,
    chooseFiles,
  }) => {
    if (target !== 'core') return;
    const file = path.join(folder(), 'orders.sql');
    await chooseFiles([file]);
    const first = await core.sqlFiles.write({ path: file, text: 'one\n', ...utf8, expect: 'new' });
    if (first.status !== 'written') throw new Error('not written');
    rmSync(file);
    expect(
      await core.sqlFiles.write({ path: file, text: 'x', ...utf8, expect: { hash: first.hash } }),
    ).toEqual({
      status: 'changed',
      current: null,
    });
  });

  test('refuses each invalid file with its reason (core: real files)', async ({
    core,
    target,
    chooseFiles,
  }) => {
    if (target !== 'core') return;
    const dir = folder();
    const put = (name: string, data: string | Buffer) => {
      writeFileSync(path.join(dir, name), data);
      return path.join(dir, name);
    };
    mkdirSync(path.join(dir, 'folder.sql'));
    const cases = [
      [path.join(dir, 'folder.sql'), 'notAFile'],
      [put('big.sql', Buffer.alloc(SQL_FILE_MAX_BYTES + 1, 0x61)), 'tooLarge'],
      [put('nul.sql', Buffer.from([0x61, 0x00])), 'binary'],
      [put('latin1.sql', Buffer.from('café', 'latin1')), 'encoding'],
    ] as const;
    await chooseFiles(cases.map(([file]) => file));
    for (const [file, reason] of cases)
      await expect(core.sqlFiles.read({ path: file }), reason).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason },
      });
    await expect(
      core.sqlFiles.write({ path: path.join(dir, 'folder.sql'), text: 'x', ...utf8, expect: 'any' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notAFile' } });
  });

  test("refuses paths in the core's own folders as appData, even when chosen (core: real files)", async ({
    core,
    target,
    chooseFiles,
  }) => {
    if (target !== 'core') return;
    const { dataDir } = await core.app.info();
    const inside = path.join(dataDir, 'x.sql');
    await chooseFiles([inside]);
    await expect(core.sqlFiles.read({ path: inside })).rejects.toMatchObject({ data: { reason: 'appData' } });
    await expect(
      core.sqlFiles.write({ path: inside, text: 'x', ...utf8, expect: 'new' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'appData' } });
  });

  test('refuses a file the user never chose for read, write and stat (core: real files)', async ({
    core,
    target,
  }) => {
    if (target !== 'core') return;
    const dir = folder();
    const secret = path.join(dir, 'credentials');
    writeFileSync(secret, 'token');
    const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
    await expect(core.sqlFiles.read({ path: secret })).rejects.toMatchObject(notChosen);
    await expect(
      core.sqlFiles.write({ path: secret, text: 'x', ...utf8, expect: 'any' }),
    ).rejects.toMatchObject(notChosen);
    expect(await core.sqlFiles.stat({ paths: [secret] })).toEqual([{ path: secret, exists: false }]);
    // No call a renderer can make adds a grant: not a write, not forget's keep list.
    const created = path.join(dir, 'new.sql');
    await expect(
      core.sqlFiles.write({ path: created, text: 'x', ...utf8, expect: 'new' }),
    ).rejects.toMatchObject(notChosen);
    await core.sqlFiles.forget({ keep: [secret, created] });
    await expect(core.sqlFiles.read({ path: secret })).rejects.toMatchObject(notChosen);
    expect(readFileSync(secret, 'utf8')).toBe('token');
  });

  test('forgets the files the user chose, keeping the ones listed', async ({ core, target, chooseFiles }) => {
    const dir = folder();
    const [kept, dropped] = [path.join(dir, 'kept.sql'), path.join(dir, 'dropped.sql')];
    await chooseFiles([kept, dropped]);
    for (const file of [kept, dropped])
      await core.sqlFiles.write({ path: file, text: 'select 1;\n', ...utf8, expect: 'new' });
    await core.sqlFiles.forget({ keep: [kept] });
    expect(await core.sqlFiles.read({ path: kept })).toMatchObject({ text: 'select 1;\n' });
    // The mock grants every path, so only the core forgets.
    if (target === 'core')
      await expect(core.sqlFiles.read({ path: dropped })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notChosen' },
      });
  });
});

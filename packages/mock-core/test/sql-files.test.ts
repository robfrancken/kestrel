import { describe, expect, it } from 'vitest';

import { MOCK_SQL_FILE_PATHS } from '../src/testing';
import { memoryStorage, setup } from './helpers';

// sqlFiles.* in browser mode (database 1.x §6.3): the mock's "disk" is the persisted slice
// suite.mock.v1.<scenario>.sqlFiles, read on every call, so a browser test changes a file "outside" by editing it.

async function sha256(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
const utf8 = { encoding: 'utf8', eol: 'lf' } as const;

describe('sqlFiles in the mock', () => {
  it('creates, reads, writes over its version and reports a changed one', async () => {
    const { core, close } = setup({ scenario: 'empty' });
    const file = '/tmp/a.sql';
    const first = await core.sqlFiles.write({ path: file, text: 'one\n', ...utf8, expect: 'new' });
    expect(first).toMatchObject({ status: 'written', hash: await sha256('one\n'), size: 4 });
    expect(await core.sqlFiles.read({ path: file })).toMatchObject({ path: file, text: 'one\n', ...utf8 });
    if (first.status !== 'written') throw new Error('not written');
    const second = await core.sqlFiles.write({
      path: file,
      text: 'two\n',
      ...utf8,
      expect: { hash: first.hash },
    });
    expect(second).toMatchObject({ status: 'written', hash: await sha256('two\n') });
    expect(
      await core.sqlFiles.write({ path: file, text: 'x', ...utf8, expect: { hash: first.hash } }),
    ).toMatchObject({
      status: 'changed',
      current: { hash: await sha256('two\n') },
    });
    expect(await core.sqlFiles.write({ path: file, text: 'x', ...utf8, expect: 'new' })).toMatchObject({
      status: 'exists',
    });
    await expect(core.sqlFiles.read({ path: '/tmp/none.sql' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await core.sqlFiles.stat({ paths: [file, '/tmp/none.sql'] })).toMatchObject([
      { path: file, exists: true, hash: await sha256('two\n') },
      { path: '/tmp/none.sql', exists: false },
    ]);
    close();
  });

  it('hashes the encoded bytes: BOM, UTF-16 and CRLF included', async () => {
    const { core, close } = setup({ scenario: 'empty' });
    const written = await core.sqlFiles.write({
      path: '/tmp/be.sql',
      text: 'a\nb\n',
      encoding: 'utf16be',
      eol: 'crlf',
      expect: 'new',
    });
    const bytes = new Uint8Array([0xfe, 0xff, 0, 0x61, 0, 0x0d, 0, 0x0a, 0, 0x62, 0, 0x0d, 0, 0x0a]);
    expect(written).toMatchObject({ hash: await sha256(bytes), size: bytes.length });
    const bom = await core.sqlFiles.write({
      path: '/tmp/bom.sql',
      text: 'é',
      encoding: 'utf8bom',
      eol: 'lf',
      expect: 'new',
    });
    expect(bom).toMatchObject({ hash: await sha256('\uFEFFé'), size: 5 });
    close();
  });

  it('reads its files from storage on every call, so a test can change or delete one outside', async () => {
    const storage = memoryStorage();
    const { core, close } = setup({ scenario: 'files', storage });
    const [monthly] = MOCK_SQL_FILE_PATHS;
    const read = await core.sqlFiles.read({ path: monthly! });
    const key = 'suite.mock.v1.files.sqlFiles';
    const disk = JSON.parse(storage.getItem(key)!) as Record<string, { text: string }>;
    disk[monthly!]!.text = 'select 2;\n';
    storage.setItem(key, JSON.stringify(disk));
    const [changed] = await core.sqlFiles.stat({ paths: [monthly!] });
    expect(changed).toMatchObject({ exists: true, hash: await sha256('select 2;\n') });
    expect(changed).not.toMatchObject({ hash: read.hash });
    delete disk[monthly!];
    storage.setItem(key, JSON.stringify(disk));
    expect(await core.sqlFiles.stat({ paths: [monthly!] })).toEqual([{ path: monthly, exists: false }]);
    close();
  });

  it('keeps its files across a reload', async () => {
    const storage = memoryStorage();
    const first = setup({ scenario: 'empty', storage });
    await first.core.sqlFiles.write({ path: '/tmp/kept.sql', text: 'kept', ...utf8, expect: 'new' });
    first.close();
    const second = setup({ scenario: 'empty', storage });
    expect((await second.core.sqlFiles.read({ path: '/tmp/kept.sql' })).text).toBe('kept');
    second.close();
  });
});

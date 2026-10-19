import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSqlFiles, type SqlFiles } from '#core/files';
import { couldMatch, remoteHost } from '#core/files/grants';
import { createPathGrants, type PathGrants } from '#core/files/path-grants';
import { silentLogger } from '#core/server/logger';
import type { CorePaths } from '#core/services';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore } from '#core/store/types';

// Review of #102: the core touches nothing on the disk for a path no grant could match, judged from the text alone.
// Otherwise a renderer's `\\evil.example\s\x.csv` makes the core open SMB to that host (leaking the user's NTLM hash on
// Windows), and `/net/<host>/…` mounts on access (macOS and Linux autofs).

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return { ...real, realpath: vi.fn(real.realpath), lstat: vi.fn(real.lstat), stat: vi.fn(real.stat) };
});
const touched = () =>
  [fsPromises.realpath, fsPromises.lstat, fsPromises.stat].reduce(
    (count, spy) => count + vi.mocked(spy).mock.calls.length,
    0,
  );

let root: string;
let paths: CorePaths;
let store: AppStore;
let grants: PathGrants;
let files: SqlFiles;
beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'no-io-')));
  paths = {
    dataDir: path.join(root, 'data'),
    tempDir: path.join(root, 'temp'),
    logsDir: path.join(root, 'logs'),
  };
  mkdirSync(path.join(root, 'work'));
  writeFileSync(path.join(root, 'work', 'people.csv'), 'id\n');
  writeFileSync(path.join(root, 'work', 'query.sql'), 'select 1;\n');
  store = createMemoryStore();
  grants = createPathGrants({ paths });
  files = createSqlFiles({ paths, logger: silentLogger, store });
  await grants.grant('read', [path.join(root, 'work', 'people.csv')]);
  await files.grant([path.join(root, 'work', 'query.sql')]);
  vi.clearAllMocks();
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };

describe('a path no grant could match is refused before any disk access', () => {
  it('for the transfer and import/export methods: another name, another kind, or an automounted host', async () => {
    for (const input of [
      '/net/evil.example/share/x.csv',
      '/net/evil.example/share/people.csv',
      '/etc/passwd',
    ])
      await expect(grants.require(input, 'read'), input).rejects.toMatchObject(notChosen);
    await expect(grants.require(path.join(root, 'work', 'people.csv'), 'write')).rejects.toMatchObject(
      notChosen,
    );
    expect(touched()).toBe(0);
    // The chosen file itself still resolves (and touches the disk to do so).
    await expect(grants.require(path.join(root, 'work', 'people.csv'), 'read')).resolves.toBe(
      path.join(root, 'work', 'people.csv'),
    );
    expect(touched()).toBeGreaterThan(0);
  });

  it('for sqlFiles.read, write, stat and forget', async () => {
    const input = '/net/evil.example/share/query.sql';
    await expect(files.read(input)).rejects.toMatchObject(notChosen);
    await expect(files.read('/net/evil.example/share/other.sql')).rejects.toMatchObject(notChosen);
    await expect(
      files.write({ path: input, text: 'x', encoding: 'utf8', eol: 'lf', expect: 'any' }),
    ).rejects.toMatchObject(notChosen);
    expect(await files.stat([input])).toEqual([{ path: input, exists: false }]);
    await files.forget([input, '/net/evil.example/share/other.sql']);
    expect(touched()).toBe(0);
  });
});

describe('couldMatch: the text a grant has to share', () => {
  const grant = (file: string, chosen?: string) => ({
    path: file,
    ...(chosen === undefined ? {} : { chosen }),
  });

  it('the file name, folded where the platform folds case', () => {
    expect(couldMatch('/q/People.csv', [grant('/w/people.csv')], 'darwin')).toBe(true);
    expect(couldMatch('/q/People.csv', [grant('/w/people.csv')], 'linux')).toBe(false);
    expect(couldMatch('/q/other.csv', [grant('/w/people.csv')], 'darwin')).toBe(false);
    expect(couldMatch('/q/x.csv', [], 'darwin')).toBe(false);
    // A link the user chose: its own name, not only its target's.
    expect(couldMatch('/q/link.csv', [grant('/w/target.csv', '/q/link.csv')], 'linux')).toBe(true);
  });

  it('on Windows, the host of a UNC path, in every spelling', () => {
    const local = [grant('C:\\Users\\me\\people.csv')];
    for (const input of [
      '\\\\evil.example\\s\\people.csv',
      '//evil.example/s/people.csv',
      '\\\\?\\UNC\\evil.example\\s\\people.csv',
      '\\\\.\\UNC\\evil.example\\s\\people.csv',
    ]) {
      expect(remoteHost(input, 'win32'), input).toBe('evil.example');
      expect(couldMatch(input, local, 'win32'), input).toBe(false);
    }
    const share = [grant('\\\\NAS\\data\\people.csv')];
    expect(couldMatch('\\\\nas\\data\\people.csv', share, 'win32')).toBe(true);
    expect(couldMatch('\\\\?\\UNC\\NAS\\data\\people.csv', share, 'win32')).toBe(true);
    expect(couldMatch('\\\\evil\\data\\people.csv', share, 'win32')).toBe(false);
    expect(remoteHost('C:\\Users\\me\\people.csv', 'win32')).toBeNull();
    expect(remoteHost('\\\\?\\C:\\Users\\me\\people.csv', 'win32')).toBeNull();
  });

  it('on macOS and Linux, the host under /net', () => {
    expect(remoteHost('/net/evil.example/share/people.csv', 'darwin')).toBe('evil.example');
    expect(remoteHost('/network/people.csv', 'linux')).toBeNull();
    expect(couldMatch('/net/evil.example/s/people.csv', [grant('/Users/me/people.csv')], 'darwin')).toBe(
      false,
    );
    expect(couldMatch('/net/nas/s/people.csv', [grant('/net/nas/s/people.csv')], 'linux')).toBe(true);
  });
});

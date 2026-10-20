import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSqlFiles, type SqlFiles } from '#core/files';
import { couldMatch } from '#core/files/grants';
import { followLinks, remoteLocation, type LinkIo } from '#core/files/paths';
import { createPathGrants, type PathGrants } from '#core/files/path-grants';
import { createSavedPathGrants } from '#core/files/saved-grants';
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

  // Review of #106: the check reads the text the disk access uses (path.resolve), and on Windows every \\?\ or \\.\
  // path but a drive's counts as remote.
  it('on Windows, every remote spelling, judged as path.resolve leaves it, without touching the disk', () => {
    const local = [grant('C:\\Users\\me\\people.csv')];
    const unc = [
      '\\\\evil.example\\s\\people.csv',
      '//evil.example/s/people.csv',
      '\\\\?\\UNC\\evil.example\\s\\people.csv',
      '\\\\.\\UNC\\evil.example\\s\\people.csv',
      '\\\\?\\unc\\EVIL.example\\s\\people.csv',
      '\\\\?\\C:\\..\\UNC\\evil.example\\s\\people.csv',
    ];
    for (const input of unc) {
      expect(remoteLocation(input, 'win32'), input).toBe('unc:evil.example');
      expect(couldMatch(input, local, 'win32'), input).toBe(false);
    }
    for (const input of [
      '\\\\?\\GLOBALROOT\\Device\\Mup\\evil.example\\s\\people.csv',
      '\\\\.\\GLOBALROOT\\Device\\Mup\\evil.example\\s\\people.csv',
      '\\\\?\\Global\\UNC\\evil.example\\s\\people.csv',
      '\\\\?\\Volume{1234}\\x\\people.csv',
      '\\\\.\\pipe\\people.csv',
    ]) {
      expect(remoteLocation(input, 'win32'), input).toMatch(/^device:/);
      expect(couldMatch(input, local, 'win32'), input).toBe(false);
    }
    expect(touched()).toBe(0);
  });

  it('on Windows, a remote path matches only a grant on the same host, or in the same device folder', () => {
    const share = [grant('\\\\NAS\\data\\people.csv')];
    expect(couldMatch('\\\\nas\\data\\people.csv', share, 'win32')).toBe(true);
    expect(couldMatch('\\\\?\\UNC\\NAS\\data\\people.csv', share, 'win32')).toBe(true);
    expect(couldMatch('\\\\evil\\data\\people.csv', share, 'win32')).toBe(false);
    const mup = '\\\\?\\GLOBALROOT\\Device\\Mup\\nas\\data\\people.csv';
    expect(couldMatch(mup, [grant(mup)], 'win32')).toBe(true);
    expect(couldMatch('\\\\?\\GLOBALROOT\\Device\\Mup\\evil\\data\\people.csv', [grant(mup)], 'win32')).toBe(
      false,
    );
    for (const local of [
      'C:\\Users\\me\\people.csv',
      '\\\\?\\C:\\Users\\me\\people.csv',
      '\\\\.\\c:\\x\\people.csv',
    ])
      expect(remoteLocation(local, 'win32'), local).toBeNull();
  });

  it('on macOS and Linux, the host under /net, also spelt //net, /./net, /tmp/../net or /NET where case folds', async () => {
    const local = [grant('/Users/me/people.csv')];
    for (const input of [
      '/net/evil.example/s/people.csv',
      '//net/evil.example/s/people.csv',
      '/./net/evil.example/s/people.csv',
      '/tmp/../net/evil.example/s/people.csv',
    ])
      for (const platform of ['darwin', 'linux'] as const) {
        expect(remoteLocation(input, platform), `${platform} ${input}`).toBe('net:evil.example');
        expect(couldMatch(input, local, platform), `${platform} ${input}`).toBe(false);
      }
    expect(remoteLocation('/NET/evil.example/s/people.csv', 'darwin')).toBe('net:evil.example');
    expect(remoteLocation('/NET/evil.example/s/people.csv', 'linux')).toBeNull();
    expect(remoteLocation('/network/people.csv', 'linux')).toBeNull();
    expect(couldMatch('/net/nas/s/people.csv', [grant('/net/nas/s/people.csv')], 'linux')).toBe(true);
    // And through require, on this machine: refused before any disk access.
    for (const input of ['//net/evil.example/s/people.csv', '/tmp/../net/evil.example/s/people.csv'])
      await expect(grants.require(input, 'read'), input).rejects.toMatchObject(notChosen);
    await expect(files.read('/./net/evil.example/s/query.sql')).rejects.toMatchObject(notChosen);
    expect(touched()).toBe(0);
  });

  // #115's review: macOS's automounter also mounts a host's shares under /Network/Servers (auto_master's -fstab map).
  it('on macOS, the host under /Network/Servers, as under /net', () => {
    const local = [grant('/Users/me/people.csv')];
    for (const input of [
      '/Network/Servers/evil.example/s/people.csv',
      '/network/servers/EVIL.example/s/people.csv',
      '/tmp/../Network/Servers/evil.example/s/people.csv',
    ]) {
      expect(remoteLocation(input, 'darwin'), input).toBe('net:evil.example');
      expect(couldMatch(input, local, 'darwin'), input).toBe(false);
    }
    // Only a grant on the same host matches, by either folder of the automounter.
    const nas = '/Network/Servers/nas/s/people.csv';
    expect(couldMatch('/Network/Servers/NAS/s/people.csv', [grant(nas)], 'darwin')).toBe(true);
    expect(couldMatch(nas, [grant('/net/nas/s/people.csv')], 'darwin')).toBe(true);
    expect(couldMatch('/Network/Servers/evil/s/people.csv', [grant(nas)], 'darwin')).toBe(false);
    // The folder itself names no host, and Linux has no such folder.
    expect(remoteLocation('/Network/Servers', 'darwin')).toBeNull();
    expect(remoteLocation(nas, 'linux')).toBeNull();
    expect(touched()).toBe(0);
  });

  // ROB-138: recent macOS mounts the automounter's folders on the data volume, so /System/Volumes/Data/net/<host> and
  // /System/Volumes/Data/Network/Servers/<host> reach the host too.
  it("on macOS, the host under the data volume's /net and /Network/Servers, as under /", () => {
    const local = [grant('/Users/me/people.csv')];
    for (const input of [
      '/System/Volumes/Data/net/evil.example/s/people.csv',
      '/system/volumes/DATA/NET/EVIL.example/s/people.csv',
      '/System/Volumes/Data/Network/Servers/evil.example/s/people.csv',
      '/tmp/../System/Volumes/Data/Network/Servers/evil.example/s/people.csv',
    ]) {
      expect(remoteLocation(input, 'darwin'), input).toBe('net:evil.example');
      expect(couldMatch(input, local, 'darwin'), input).toBe(false);
    }
    // The same host by any of the automounter's folders.
    const nas = [grant('/Network/Servers/nas/s/people.csv')];
    expect(couldMatch('/System/Volumes/Data/net/NAS/s/people.csv', nas, 'darwin')).toBe(true);
    expect(couldMatch('/System/Volumes/Data/net/evil/s/people.csv', nas, 'darwin')).toBe(false);
    // The folders themselves name no host, the rest of the data volume is local, and Linux has no such folders.
    expect(remoteLocation('/System/Volumes/Data/net', 'darwin')).toBeNull();
    expect(remoteLocation('/System/Volumes/Data/Network/Servers', 'darwin')).toBeNull();
    expect(remoteLocation('/System/Volumes/Data/Users/me/people.csv', 'darwin')).toBeNull();
    expect(remoteLocation('/System/Volumes/Data/net/evil.example/s/people.csv', 'linux')).toBeNull();
    expect(touched()).toBe(0);
  });

  // ROB-138: APFS compares names after normalization and case folding, so non-ASCII letters can spell those folders,
  // which JavaScript's /i misses (the Kelvin sign is K to APFS, not to /i).
  it('on macOS, the folders spelt with non-ASCII letters or ignorable characters', () => {
    for (const input of [
      '/NetworK/Servers/evil.example/s/people.csv',
      '/Network/ſervers/evil.example/s/people.csv',
      '/Syﬆem/Volumes/Data/net/evil.example/s/people.csv',
      '/System/Volumes/Data/ne‍t/evil.example/s/people.csv',
      '/nét/evil.example/s/people.csv',
    ]) {
      expect(remoteLocation(input, 'darwin'), input).toBe('net:evil.example');
      expect(couldMatch(input, [grant('/Users/me/people.csv')], 'darwin'), input).toBe(false);
    }
    // The host itself still folds ASCII only (re-check of #106), and Linux compares names as they are.
    expect(remoteLocation('/Network/Servers/Kelvin/s/x', 'darwin')).toBe('net:Kelvin');
    expect(remoteLocation('/NetworK/Servers/evil.example/s/x', 'linux')).toBeNull();
    expect(remoteLocation('/Ket/evil.example/s/x', 'linux')).toBeNull();
    expect(touched()).toBe(0);
  });

  it.runIf(process.platform === 'darwin')(
    'on macOS, a /Network/Servers or data volume path no grant is on is refused before any disk access',
    async () => {
      for (const input of [
        '/Network/Servers/evil.example/s/people.csv',
        '/NETWORK/Servers/evil.example/s/people.csv',
        '/NetworK/Servers/evil.example/s/people.csv',
        '/System/Volumes/Data/net/evil.example/s/people.csv',
        '/System/Volumes/Data/Network/Servers/evil.example/s/people.csv',
      ])
        await expect(grants.require(input, 'read'), input).rejects.toMatchObject(notChosen);
      await expect(files.read('/Network/Servers/evil.example/s/query.sql')).rejects.toMatchObject(notChosen);
      await expect(files.read('/System/Volumes/Data/net/evil.example/s/query.sql')).rejects.toMatchObject(
        notChosen,
      );
      expect(touched()).toBe(0);
    },
  );
});

// ROB-138: a saved key, database or project path is checked by the same text rules.
describe('a saved path no grant could match is refused before any disk access', () => {
  it("on macOS, a key under /Network/Servers or the data volume's automounter folders", async () => {
    const key = path.join(root, 'work', 'id_ed25519');
    writeFileSync(key, 'PRIVATE KEY');
    const saved = createSavedPathGrants({ store, paths, platform: 'darwin' });
    await saved.grant('key', [key]);
    vi.clearAllMocks();
    for (const input of [
      '/Network/Servers/evil.example/x/id_ed25519',
      '/System/Volumes/Data/net/evil.example/x/id_ed25519',
      '/System/Volumes/Data/Network/Servers/evil.example/x/id_ed25519',
      '/NetworK/Servers/evil.example/x/id_ed25519',
    ])
      await expect(saved.require('key', input), input).rejects.toMatchObject(notChosen);
    expect(touched()).toBe(0);
  });
});

// ROB-138: /.vol/<device>/<file id> names any folder on macOS by its id, and a lookup from there goes into what is
// mounted on the way: /.vol/<device>/2/net/<host>/… reaches the automounter as /net/<host>/… does.
describe('macOS /.vol is refused as /proc is', () => {
  const vol = ['/.vol/16777234/2/net/evil.example/s/people.csv', '/.VOL/16777234/2/x/people.csv'];

  it('before any disk access, and as where a link leads', async () => {
    const looked: string[] = [];
    const io: LinkIo = {
      platform: 'darwin',
      lstat: (file) => {
        looked.push(file);
        return Promise.resolve({ isSymbolicLink: () => file === '/w/disk' });
      },
      readlink: () => Promise.resolve('/.vol/16777234/2'),
    };
    for (const input of vol)
      await expect(
        followLinks(input, () => true, io),
        input,
      ).rejects.toMatchObject(notChosen);
    expect(looked).toEqual([]);
    await expect(followLinks('/w/disk/net/evil.example/s/people.csv', () => true, io)).rejects.toMatchObject(
      notChosen,
    );
    expect(looked).toEqual(['/w', '/w/disk']);
    // Elsewhere a .vol folder is an ordinary one.
    await expect(followLinks('/.vol/x/people.csv', () => true, { ...io, platform: 'linux' })).resolves.toBe(
      '/.vol/x/people.csv',
    );
  });

  it.runIf(process.platform === 'darwin')('through the grants, also for a granted name', async () => {
    for (const input of vol)
      await expect(grants.require(input, 'read'), input).rejects.toMatchObject(notChosen);
    await expect(files.read('/.vol/16777234/2/net/evil.example/s/query.sql')).rejects.toMatchObject(
      notChosen,
    );
    expect(touched()).toBe(0);
  });
});

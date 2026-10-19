import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { followLinks, realPathOf, resolveFile, type LinkIo } from '#core/files/paths';
import type { CorePaths } from '#core/services';
import { clearTouched, offLimits, symlinkOrSkip, touchedPaths, underNet, useLinksOut } from './fs-guard';

vi.mock('node:fs/promises', async (original) => (await import('./fs-guard')).guardedFs(await original()));

// Database 1.x §6.3: SQL file paths come back absolute (the link's own path) and never lead into {brand}'s folders,
// also by another path to the same folder (ROB-89).

let root: string;
let paths: CorePaths;
beforeEach(() => {
  // Not suite-*: on Linux tmpdir is /tmp, where suite-* folders are earlier cores' temp folders.
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'sql-paths-')));
  paths = {
    dataDir: path.join(root, 'data'),
    tempDir: path.join(root, 'temp'),
    logsDir: path.join(root, 'logs'),
  };
  for (const dir of [paths.dataDir, paths.tempDir, paths.logsDir]) mkdirSync(dir);
  mkdirSync(path.join(root, 'work'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('resolveFile', () => {
  it('resolves relative segments and returns the real path for checks', async () => {
    const file = path.join(root, 'work', 'a.sql');
    writeFileSync(file, '');
    expect(await resolveFile(path.join(root, 'work', '..', 'work', 'a.sql'), paths)).toMatchObject({
      path: file,
      real: file,
    });
  });

  it('resolves a new file through its real parent', async () => {
    const file = path.join(root, 'work', 'new.sql');
    expect(await resolveFile(file, paths)).toMatchObject({ path: file, real: file });
  });

  it("returns a symlink's own path, with its target as the real path", async ({ skip }) => {
    const target = path.join(root, 'work', 'target.sql');
    writeFileSync(target, '');
    const link = path.join(root, 'link.sql');
    symlinkOrSkip(target, link, skip);
    expect(await resolveFile(link, paths)).toMatchObject({ path: link, real: target });
  });

  for (const folder of ['dataDir', 'tempDir', 'logsDir'] as const) {
    it(`refuses paths inside the ${folder} as appData`, async () => {
      for (const file of [
        path.join(paths[folder], 'x.sql'),
        path.join(paths[folder], 'deep', 'y.sql'),
        paths[folder],
      ])
        await expect(resolveFile(file, paths)).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'appData' },
        });
    });
  }

  it('refuses a symlink that leads into the data folder, and a linked folder that does', async ({ skip }) => {
    const inside = path.join(paths.dataDir, 'store.sql');
    writeFileSync(inside, '');
    symlinkOrSkip(inside, path.join(root, 'work', 'innocent.sql'), skip);
    await expect(resolveFile(path.join(root, 'work', 'innocent.sql'), paths)).rejects.toMatchObject({
      data: { reason: 'appData' },
    });
    symlinkOrSkip(paths.dataDir, path.join(root, 'work', 'folder'), skip);
    await expect(resolveFile(path.join(root, 'work', 'folder', 'new.sql'), paths)).rejects.toMatchObject({
      data: { reason: 'appData' },
    });
  });

  it('refuses a new file in missing folders under a linked path to the data folder', async ({ skip }) => {
    symlinkOrSkip(root, path.join(root, 'work', 'alias'), skip);
    const file = path.join(root, 'work', 'alias', 'data', 'deep', 'er', 'new.sql');
    await expect(resolveFile(file, paths)).rejects.toMatchObject({ data: { reason: 'appData' } });
  });

  // macOS: /System/Volumes/Data/<path> is <path> (a firmlink), and realpath leaves it as it is.
  const firmlinked = (target: string) => path.join('/System/Volumes/Data', target);
  it.runIf(process.platform === 'darwin')(
    'refuses the data, temp and logs folders by another path to the same folder (a firmlink)',
    async ({ skip }) => {
      if (!existsSync(firmlinked(root))) skip('no firmlinked Data volume here');
      for (const folder of [paths.dataDir, paths.tempDir, paths.logsDir])
        for (const file of [path.join(folder, 'x.sql'), path.join(folder, 'deep', 'y.sql')])
          await expect(resolveFile(firmlinked(file), paths), file).rejects.toMatchObject({
            data: { reason: 'appData' },
          });
      const work = path.join(root, 'work', 'a.sql');
      expect((await resolveFile(firmlinked(work), paths)).path).toBe(firmlinked(work));
    },
  );

  it('allows a sibling folder whose name starts like the data folder', async () => {
    mkdirSync(path.join(root, 'data-backup'));
    const file = path.join(root, 'data-backup', 'a.sql');
    expect(await resolveFile(file, paths)).toMatchObject({ path: file, real: file });
  });

  it('allows the folder above the data folder', async () => {
    const file = path.join(root, 'a.sql');
    expect((await resolveFile(file, paths)).path).toBe(file);
  });

  it('refuses a path it cannot resolve: a link loop', async ({ skip }) => {
    const [a, b] = [path.join(root, 'work', 'a'), path.join(root, 'work', 'b')];
    symlinkOrSkip(b, a, skip);
    symlinkOrSkip(a, b, skip);
    for (const file of [a, path.join(a, 'x.sql')])
      await expect(resolveFile(file, paths)).rejects.toMatchObject({
        code: 'IO_ERROR',
        data: { code: 'ELOOP' },
      });
  });

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
    'refuses a path it cannot resolve: a folder it may not search',
    async () => {
      const locked = path.join(root, 'work', 'locked');
      mkdirSync(locked);
      chmodSync(locked, 0o000);
      try {
        await expect(resolveFile(path.join(locked, 'x.sql'), paths)).rejects.toMatchObject({
          code: 'IO_ERROR',
          message: 'x.sql could not be opened (EACCES)',
          data: { code: 'EACCES' },
        });
      } finally {
        chmodSync(locked, 0o700);
      }
    },
  );
});

describe("an earlier core's temp folders", () => {
  it('refuses every sibling of the temp folder named like it up to the process id', async () => {
    // The core's temp folder is <tmp>/suite-<pid>; a crashed core's may still hold a tool's option file.
    const live = { ...paths, tempDir: path.join(root, 'suite-123') };
    mkdirSync(path.join(root, 'suite-456', 'tool-x'), { recursive: true });
    writeFileSync(path.join(root, 'suite-456', 'tool-x', 'client.cnf'), '[client]');
    for (const file of [
      path.join(root, 'suite-456', 'tool-x', 'client.cnf'),
      path.join(root, 'suite-456', 'new.sql'),
      path.join(root, 'suite-beekeeper-abc123', 'x.sql'),
      path.join(root, 'suite-123', 'x.sql'),
    ])
      await expect(resolveFile(file, live), file).rejects.toMatchObject({ data: { reason: 'appData' } });
    for (const file of [
      path.join(root, 'work', 'x.sql'),
      path.join(root, 'suites', 'x.sql'),
      path.join(root, 'x.sql'),
    ])
      expect((await resolveFile(file, live)).path).toBe(file);
  });

  it.runIf(process.platform === 'darwin')('refuses one reached by a firmlinked path', async ({ skip }) => {
    if (!existsSync(path.join('/System/Volumes/Data', root))) skip('no firmlinked Data volume here');
    const live = { ...paths, tempDir: path.join(root, 'suite-123') };
    mkdirSync(path.join(root, 'suite-456'));
    for (const file of [path.join(root, 'suite-456', 'x.sql'), path.join(root, 'suite-789', 'new.sql')])
      await expect(resolveFile(path.join('/System/Volumes/Data', file), live), file).rejects.toMatchObject({
        data: { reason: 'appData' },
      });
  });

  it.runIf(process.platform !== 'win32')(
    'refuses suite-* folders in /tmp and /var/tmp too, where a core with another TMPDIR left its own',
    async () => {
      const live = { ...paths, tempDir: path.join(root, 'suite-123') };
      for (const file of [
        '/tmp/suite-456/client.cnf',
        '/var/tmp/suite-9/x.sql',
        '/tmp/suite-import-ab/x.sql',
      ])
        await expect(resolveFile(file, live), file).rejects.toMatchObject({ data: { reason: 'appData' } });
      expect((await resolveFile('/tmp/queries/x.sql', live)).path).toBe('/tmp/queries/x.sql');
    },
  );

  it('refuses one reached through a symlink', async ({ skip }) => {
    const live = { ...paths, tempDir: path.join(root, 'suite-123') };
    mkdirSync(path.join(root, 'suite-456'));
    symlinkOrSkip(path.join(root, 'suite-456'), path.join(root, 'work', 'innocent'), skip);
    await expect(resolveFile(path.join(root, 'work', 'innocent', 'x.sql'), live)).rejects.toMatchObject({
      data: { reason: 'appData' },
    });
  });
});

describe("the app's install folders", () => {
  it('refuses paths in the install and resources folders main passes, also through a symlink', async ({
    skip,
  }) => {
    const [resources, bin] = [path.join(root, 'app', 'Resources'), path.join(root, 'app', 'MacOS')];
    for (const dir of [resources, bin]) mkdirSync(dir, { recursive: true });
    const withApp = { ...paths, appDirs: [resources, bin] };
    for (const file of [path.join(resources, 'app.asar'), path.join(bin, 'x.sql')])
      await expect(resolveFile(file, withApp)).rejects.toMatchObject({ data: { reason: 'appData' } });
    symlinkOrSkip(resources, path.join(root, 'work', 'res'), skip);
    await expect(resolveFile(path.join(root, 'work', 'res', 'x.sql'), withApp)).rejects.toMatchObject({
      data: { reason: 'appData' },
    });
    expect((await resolveFile(path.join(root, 'app', 'x.sql'), withApp)).path).toBe(
      path.join(root, 'app', 'x.sql'),
    );
  });
});

// Re-check of #106 (ROB-121): a path whose text is local can still lead into a remote mount through a link (Linux
// /proc/self/root/net/<host>/…, macOS /Volumes/<startup disk>/net/<host>/…, where the startup disk's entry is a link to
// /). realpath follows it, and the automounter mounts the host. So each link's target is checked before it is touched.
describe('links into a network or system location', () => {
  const leadsAway = {
    code: 'INVALID_INPUT',
    message: "people.csv leads to a network or system location that wasn't chosen",
    data: { reason: 'notChosen' },
  };

  const linkOrSkip = useLinksOut();

  it.skipIf(process.platform === 'win32')(
    'a link to / followed by net/<host>/… is refused before anything under /net is touched',
    async ({ skip }) => {
      linkOrSkip('/', path.join(root, 'work', 'disk'), skip);
      const file = path.join(root, 'work', 'disk', 'net', 'evil', 's', 'people.csv');
      clearTouched();
      await expect(resolveFile(file, paths)).rejects.toMatchObject(leadsAway);
      await expect(realPathOf(file)).rejects.toMatchObject(leadsAway);
      expect(offLimits()).toEqual([]);
      expect(touchedPaths(fsPromises).filter(underNet)).toEqual([]);
    },
  );

  it.runIf(process.platform !== 'win32')('a path under /proc/ is refused without I/O', async () => {
    clearTouched();
    for (const file of ['/proc/self/root/net/evil/s/people.csv', '/tmp/../proc/1/root/people.csv']) {
      await expect(resolveFile(file, paths), file).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notChosen' },
      });
      await expect(
        realPathOf(file, () => true),
        file,
      ).rejects.toMatchObject({ data: { reason: 'notChosen' } });
    }
    expect(touchedPaths(fsPromises)).toEqual([]);
  });

  it.runIf(process.platform !== 'win32')(
    'a link into /proc is refused before it is followed',
    async ({ skip }) => {
      linkOrSkip('/proc/self/root', path.join(root, 'work', 'self'), skip);
      clearTouched();
      await expect(
        resolveFile(path.join(root, 'work', 'self', 'net', 'evil', 's', 'people.csv'), paths),
      ).rejects.toMatchObject(leadsAway);
      expect(offLimits()).toEqual([]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'a granted file reached through a link into a granted remote location still resolves',
    async ({ skip }) => {
      linkOrSkip('/net/nas', path.join(root, 'work', 'nas'), skip);
      const file = path.join(root, 'work', 'nas', 's', 'people.csv');
      clearTouched();
      await expect(realPathOf(file)).rejects.toMatchObject(leadsAway);
      await expect(realPathOf(file, (location) => location === 'net:other')).rejects.toMatchObject(leadsAway);
      expect(offLimits()).toEqual([]);
      // Allowed, the walk goes on there (where this test's fs finds nothing, as on a share not mounted yet).
      await expect(realPathOf(file, (location) => location === 'net:nas')).resolves.toBe(
        '/net/nas/s/people.csv',
      );
      expect(offLimits().filter(underNet)).not.toEqual([]);
    },
  );

  it('follows at most 40 links on the way (ELOOP), also where realpath alone allows fewer', async ({
    skip,
  }) => {
    const link = (index: number) => path.join(root, 'work', `l${index}`);
    writeFileSync(path.join(root, 'work', 'people.csv'), 'id\n');
    symlinkOrSkip(path.join(root, 'work', 'people.csv'), link(40), skip);
    for (let index = 39; index >= 0; index--) symlinkSync(link(index + 1), link(index));
    await expect(realPathOf(link(1))).resolves.toBe(path.join(root, 'work', 'people.csv'));
    await expect(realPathOf(link(0))).rejects.toMatchObject({ code: 'IO_ERROR', data: { code: 'ELOOP' } });
  });

  it.skipIf(process.platform === 'win32')(
    'a relative link that climbs to / is refused before anything under /net is attempted',
    async ({ skip }) => {
      linkOrSkip(Array(30).fill('..').join('/'), path.join(root, 'work', 'up'), skip);
      clearTouched();
      await expect(
        resolveFile(path.join(root, 'work', 'up', 'net', 'evil', 's', 'people.csv'), paths),
      ).rejects.toMatchObject(leadsAway);
      expect(offLimits()).toEqual([]);
      expect(touchedPaths(fsPromises).filter(underNet)).toEqual([]);
    },
  );

  // A link swapped in between the walk and realpath can't lead there unseen either: the real path is checked again.
  it('refuses a real path that realpath, raced, puts in /net or /proc', async () => {
    writeFileSync(path.join(root, 'work', 'people.csv'), 'id\n');
    const file = path.join(root, 'work', 'people.csv');
    vi.mocked(fsPromises.realpath).mockResolvedValueOnce('/net/evil/x');
    await expect(realPathOf(file)).rejects.toMatchObject(leadsAway);
    vi.mocked(fsPromises.realpath).mockResolvedValueOnce('/net/evil/x');
    await expect(resolveFile(file, paths)).rejects.toMatchObject(leadsAway);
    vi.mocked(fsPromises.realpath).mockResolvedValueOnce('/net/nas/x');
    await expect(realPathOf(file, (location) => location === 'net:nas')).resolves.toBe('/net/nas/x');
    if (process.platform !== 'win32') {
      vi.mocked(fsPromises.realpath).mockResolvedValueOnce('/proc/1/root/x');
      await expect(realPathOf(file, () => true)).rejects.toMatchObject(leadsAway);
    }
  });

  it.skipIf(process.platform === 'win32')(
    "still resolves when one of the app's own folders is reached through a link into /net",
    async ({ skip }) => {
      // The core chose its folders itself, so where they lead never makes every other path fail.
      linkOrSkip('/net/nas/suite-data', path.join(root, 'data-on-nas'), skip);
      writeFileSync(path.join(root, 'work', 'a.sql'), '');
      const onNas = { ...paths, dataDir: path.join(root, 'data-on-nas') };
      await expect(resolveFile(path.join(root, 'work', 'a.sql'), onNas)).resolves.toMatchObject({
        real: path.join(root, 'work', 'a.sql'),
      });
    },
  );
});

describe('a dangling link', () => {
  it('resolves to its target, so the checks are of the file a write would create', async ({ skip }) => {
    const [link, target] = [
      path.join(root, 'work', 'new.sql'),
      path.join(root, 'work', 'made', 'target.sql'),
    ];
    mkdirSync(path.join(root, 'work', 'made'));
    symlinkOrSkip(target, link, skip);
    expect(await realPathOf(link)).toBe(target);
    expect(await resolveFile(link, paths)).toMatchObject({ path: link, real: target, id: null });
  });

  it('into the data folder is refused (appData)', async ({ skip }) => {
    symlinkOrSkip(path.join(paths.dataDir, 'planted.db'), path.join(root, 'work', 'innocent.db'), skip);
    await expect(resolveFile(path.join(root, 'work', 'innocent.db'), paths)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'appData' },
    });
  });
});

// Re-check of #106 (ROB-121) on Windows, with its path rules and a fake file system: a link target in the kernel's \??\
// spelling is classed as the \\?\ path it is, and a \\?\UNC\ path's walk starts at its share, as a \\host\share\ path's
// does.
describe('the link walk on Windows', () => {
  const leadsAway = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };

  /** A file system where `links` are links (to their values), and every other path is a folder or file. */
  function fakeFs(links: Record<string, string>): { io: LinkIo; looked: string[] } {
    const looked: string[] = [];
    const io: LinkIo = {
      platform: 'win32',
      lstat: (file) => {
        looked.push(file);
        return Promise.resolve({ isSymbolicLink: () => Object.hasOwn(links, file) });
      },
      readlink: (file) => Promise.resolve(links[file]!),
    };
    return { io, looked };
  }

  it('classes a \\??\\ link target as the device or share it names, and never resolves it as C:\\??\\…', async () => {
    const { io, looked } = fakeFs({
      'C:\\work\\mup': '\\??\\GLOBALROOT\\Device\\Mup\\evil\\s',
      'C:\\work\\unc': '\\??\\UNC\\evil\\s',
    });
    await expect(followLinks('C:\\work\\mup\\people.csv', () => false, io)).rejects.toMatchObject(leadsAway);
    await expect(followLinks('C:\\work\\unc\\people.csv', () => false, io)).rejects.toMatchObject(leadsAway);
    await expect(
      followLinks('C:\\work\\unc\\people.csv', (location) => location === 'unc:evil', io),
    ).resolves.toBe('\\\\?\\UNC\\evil\\s\\people.csv');
    // Nothing at C:\??\…, and nothing on the device or share before it was allowed.
    expect(looked.filter((file) => file.startsWith('C:\\??') || file.includes('GLOBALROOT'))).toEqual([]);
    expect(looked.filter((file) => file.includes('evil'))).toEqual(['\\\\?\\UNC\\evil\\s\\people.csv']);
  });

  it('starts the walk of a \\\\?\\UNC\\ or \\\\.\\UNC\\ path at its share, never at the server alone', async () => {
    for (const prefix of ['\\\\?\\UNC\\', '\\\\.\\UNC\\', '\\\\']) {
      const { io, looked } = fakeFs({});
      const file = `${prefix}nas\\share\\dir\\people.csv`;
      await expect(followLinks(file, () => true, io)).resolves.toBe(file);
      expect(looked, prefix).toEqual([`${prefix}nas\\share\\dir`, file]);
    }
  });
});

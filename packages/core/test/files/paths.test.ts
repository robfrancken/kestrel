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
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveSqlFile } from '#core/files/paths';
import type { CorePaths } from '#core/services';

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

function symlinkOrSkip(target: string, at: string, skip: (note: string) => void): void {
  try {
    symlinkSync(target, at);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') skip('symlinks need a privilege here');
    else throw error;
  }
}

describe('resolveSqlFile', () => {
  it('resolves relative segments and returns the real path for checks', async () => {
    const file = path.join(root, 'work', 'a.sql');
    writeFileSync(file, '');
    expect(await resolveSqlFile(path.join(root, 'work', '..', 'work', 'a.sql'), paths)).toMatchObject({
      path: file,
      real: file,
    });
  });

  it('resolves a new file through its real parent', async () => {
    const file = path.join(root, 'work', 'new.sql');
    expect(await resolveSqlFile(file, paths)).toMatchObject({ path: file, real: file });
  });

  it("returns a symlink's own path, with its target as the real path", async ({ skip }) => {
    const target = path.join(root, 'work', 'target.sql');
    writeFileSync(target, '');
    const link = path.join(root, 'link.sql');
    symlinkOrSkip(target, link, skip);
    expect(await resolveSqlFile(link, paths)).toMatchObject({ path: link, real: target });
  });

  for (const folder of ['dataDir', 'tempDir', 'logsDir'] as const) {
    it(`refuses paths inside the ${folder} as appData`, async () => {
      for (const file of [
        path.join(paths[folder], 'x.sql'),
        path.join(paths[folder], 'deep', 'y.sql'),
        paths[folder],
      ])
        await expect(resolveSqlFile(file, paths)).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'appData' },
        });
    });
  }

  it('refuses a symlink that leads into the data folder, and a linked folder that does', async ({ skip }) => {
    const inside = path.join(paths.dataDir, 'store.sql');
    writeFileSync(inside, '');
    symlinkOrSkip(inside, path.join(root, 'work', 'innocent.sql'), skip);
    await expect(resolveSqlFile(path.join(root, 'work', 'innocent.sql'), paths)).rejects.toMatchObject({
      data: { reason: 'appData' },
    });
    symlinkOrSkip(paths.dataDir, path.join(root, 'work', 'folder'), skip);
    await expect(resolveSqlFile(path.join(root, 'work', 'folder', 'new.sql'), paths)).rejects.toMatchObject({
      data: { reason: 'appData' },
    });
  });

  it('refuses a new file in missing folders under a linked path to the data folder', async ({ skip }) => {
    symlinkOrSkip(root, path.join(root, 'work', 'alias'), skip);
    const file = path.join(root, 'work', 'alias', 'data', 'deep', 'er', 'new.sql');
    await expect(resolveSqlFile(file, paths)).rejects.toMatchObject({ data: { reason: 'appData' } });
  });

  // macOS: /System/Volumes/Data/<path> is <path> (a firmlink), and realpath leaves it as it is.
  const firmlinked = (target: string) => path.join('/System/Volumes/Data', target);
  it.runIf(process.platform === 'darwin')(
    'refuses the data, temp and logs folders by another path to the same folder (a firmlink)',
    async ({ skip }) => {
      if (!existsSync(firmlinked(root))) skip('no firmlinked Data volume here');
      for (const folder of [paths.dataDir, paths.tempDir, paths.logsDir])
        for (const file of [path.join(folder, 'x.sql'), path.join(folder, 'deep', 'y.sql')])
          await expect(resolveSqlFile(firmlinked(file), paths), file).rejects.toMatchObject({
            data: { reason: 'appData' },
          });
      const work = path.join(root, 'work', 'a.sql');
      expect((await resolveSqlFile(firmlinked(work), paths)).path).toBe(firmlinked(work));
    },
  );

  it('allows a sibling folder whose name starts like the data folder', async () => {
    mkdirSync(path.join(root, 'data-backup'));
    const file = path.join(root, 'data-backup', 'a.sql');
    expect(await resolveSqlFile(file, paths)).toMatchObject({ path: file, real: file });
  });

  it('allows the folder above the data folder', async () => {
    const file = path.join(root, 'a.sql');
    expect((await resolveSqlFile(file, paths)).path).toBe(file);
  });

  it('refuses a path it cannot resolve: a link loop', async ({ skip }) => {
    const [a, b] = [path.join(root, 'work', 'a'), path.join(root, 'work', 'b')];
    symlinkOrSkip(b, a, skip);
    symlinkOrSkip(a, b, skip);
    for (const file of [a, path.join(a, 'x.sql')])
      await expect(resolveSqlFile(file, paths)).rejects.toMatchObject({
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
        await expect(resolveSqlFile(path.join(locked, 'x.sql'), paths)).rejects.toMatchObject({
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
      await expect(resolveSqlFile(file, live), file).rejects.toMatchObject({ data: { reason: 'appData' } });
    for (const file of [
      path.join(root, 'work', 'x.sql'),
      path.join(root, 'suites', 'x.sql'),
      path.join(root, 'x.sql'),
    ])
      expect((await resolveSqlFile(file, live)).path).toBe(file);
  });

  it.runIf(process.platform === 'darwin')('refuses one reached by a firmlinked path', async ({ skip }) => {
    if (!existsSync(path.join('/System/Volumes/Data', root))) skip('no firmlinked Data volume here');
    const live = { ...paths, tempDir: path.join(root, 'suite-123') };
    mkdirSync(path.join(root, 'suite-456'));
    for (const file of [path.join(root, 'suite-456', 'x.sql'), path.join(root, 'suite-789', 'new.sql')])
      await expect(resolveSqlFile(path.join('/System/Volumes/Data', file), live), file).rejects.toMatchObject(
        { data: { reason: 'appData' } },
      );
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
        await expect(resolveSqlFile(file, live), file).rejects.toMatchObject({ data: { reason: 'appData' } });
      expect((await resolveSqlFile('/tmp/queries/x.sql', live)).path).toBe('/tmp/queries/x.sql');
    },
  );

  it('refuses one reached through a symlink', async ({ skip }) => {
    const live = { ...paths, tempDir: path.join(root, 'suite-123') };
    mkdirSync(path.join(root, 'suite-456'));
    symlinkOrSkip(path.join(root, 'suite-456'), path.join(root, 'work', 'innocent'), skip);
    await expect(resolveSqlFile(path.join(root, 'work', 'innocent', 'x.sql'), live)).rejects.toMatchObject({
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
      await expect(resolveSqlFile(file, withApp)).rejects.toMatchObject({ data: { reason: 'appData' } });
    symlinkOrSkip(resources, path.join(root, 'work', 'res'), skip);
    await expect(resolveSqlFile(path.join(root, 'work', 'res', 'x.sql'), withApp)).rejects.toMatchObject({
      data: { reason: 'appData' },
    });
    expect((await resolveSqlFile(path.join(root, 'app', 'x.sql'), withApp)).path).toBe(
      path.join(root, 'app', 'x.sql'),
    );
  });
});

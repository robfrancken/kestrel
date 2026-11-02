import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createPathGrants,
  PATH_GRANT_MS,
  PATH_GRANTS_MAX,
  type PathGrantKind,
  type PathGrants,
} from '#core/files/path-grants';
import type { CorePaths } from '#core/services';
import { clearTouched, offLimits, symlinkOrSkip, touchedPaths, underNet, useLinksOut } from './fs-guard';

vi.mock('node:fs/promises', async (original) => (await import('./fs-guard')).guardedFs(await original()));

// ROB-99: the transfer and import/export methods touch only what the user chose in a dialog with `grant`: an open
// dialog's files to read, a save dialog's path to write, a directory dialog's folder to export into. By real path or
// folder identity, for an hour, in memory only; links can't widen a grant, and the app's folders stay refused.

let root: string;
let paths: CorePaths;
let grants: PathGrants;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'path-grants-')));
  paths = {
    dataDir: path.join(root, 'data'),
    tempDir: path.join(root, 'temp'),
    logsDir: path.join(root, 'logs'),
  };
  for (const dir of [paths.dataDir, paths.tempDir, paths.logsDir, path.join(root, 'work')]) mkdirSync(dir);
  grants = createPathGrants({ paths });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const work = (...names: string[]) => path.join(root, 'work', ...names);
const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
const KINDS: PathGrantKind[] = ['read', 'write', 'folder'];

describe('path grants', () => {
  it('refuses a path the user never chose, for every kind', async () => {
    writeFileSync(path.join(root, 'id_ed25519'), 'PRIVATE KEY');
    for (const kind of KINDS) {
      await expect(grants.require(path.join(root, 'id_ed25519'), kind)).rejects.toMatchObject(notChosen);
      await expect(grants.require(work(), kind)).rejects.toMatchObject(notChosen);
    }
  });

  it('allows a file chosen in the open dialog to be read, and nothing else', async () => {
    const file = work('people.csv');
    writeFileSync(file, 'id\n1\n');
    writeFileSync(work('other.csv'), 'id\n2\n');
    await grants.grant('read', [file]);
    await expect(grants.require(file, 'read')).resolves.toBe(file);
    await expect(grants.require(work('other.csv'), 'read')).rejects.toMatchObject(notChosen);
  });

  it("allows the save dialog's path to be written before the file exists, and after", async () => {
    const target = work('export.csv');
    await grants.grant('write', [target]);
    await expect(grants.require(target, 'write')).resolves.toBe(target);
    writeFileSync(target, 'id\n');
    await expect(grants.require(target, 'write')).resolves.toBe(target);
    await expect(grants.require(work('export.json'), 'write')).rejects.toMatchObject(notChosen);
  });

  it('keeps the kinds apart: a file chosen to read is never written, a path chosen to write never read', async () => {
    const [source, target] = [work('source.csv'), work('target.csv')];
    writeFileSync(source, 'id\n');
    writeFileSync(target, 'id\n');
    await grants.grant('read', [source]);
    await grants.grant('write', [target]);
    await expect(grants.require(source, 'write')).rejects.toMatchObject(notChosen);
    await expect(grants.require(source, 'folder')).rejects.toMatchObject(notChosen);
    await expect(grants.require(target, 'read')).rejects.toMatchObject(notChosen);
  });

  // WP 5.2 PR 5: a .suitedriver file chosen to install is for plugins.installFile only.
  it('keeps a plugin file apart: chosen to install, it is never read or imported, and a read grant never installs', async () => {
    const [driver, other] = [work('csv.suitedriver'), work('other.suitedriver')];
    writeFileSync(driver, 'PK');
    writeFileSync(other, 'PK');
    await grants.grant('plugin', [driver]);
    await grants.grant('import', [other]);
    await expect(grants.require(driver, 'plugin')).resolves.toBe(driver);
    await expect(grants.require(driver, 'read')).rejects.toMatchObject(notChosen);
    await expect(grants.require(driver, 'import')).rejects.toMatchObject(notChosen);
    await expect(grants.require(other, 'plugin')).rejects.toMatchObject(notChosen);
  });

  it('allows the folder chosen in the directory dialog, not its parent, a subfolder or a sibling', async () => {
    for (const dir of ['exports', 'exports/old', 'elsewhere']) mkdirSync(work(dir));
    await grants.grant('folder', [work('exports')]);
    await expect(grants.require(work('exports'), 'folder')).resolves.toBe(work('exports'));
    for (const other of [work(), work('exports', 'old'), work('elsewhere')])
      await expect(grants.require(other, 'folder')).rejects.toMatchObject(notChosen);
    await expect(grants.require(work('exports'), 'write')).rejects.toMatchObject(notChosen);
  });

  it('grants only absolute paths, skips one it cannot resolve, and refuses a relative one', async ({
    skip,
  }) => {
    symlinkOrSkip(work('loop'), work('loop'), skip);
    await grants.grant('read', ['relative.csv', path.join(work('loop'), 'x.csv'), work('ok.csv')]);
    await expect(grants.require(work('ok.csv'), 'read')).resolves.toBe(work('ok.csv'));
    await expect(grants.require('relative.csv', 'read')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it("still refuses the app's own folders for a path the user chose", async () => {
    const inData = path.join(paths.dataDir, 'core.db');
    writeFileSync(inData, '');
    await grants.grant('read', [inData]);
    await grants.grant('write', [path.join(paths.logsDir, 'out.csv')]);
    await grants.grant('folder', [paths.tempDir]);
    const appData = { code: 'INVALID_INPUT', data: { reason: 'appData' } };
    await expect(grants.require(inData, 'read')).rejects.toMatchObject(appData);
    await expect(grants.require(path.join(paths.logsDir, 'out.csv'), 'write')).rejects.toMatchObject(appData);
    await expect(grants.require(paths.tempDir, 'folder')).rejects.toMatchObject(appData);
  });

  it('ends with the core: a new one has no grants', async () => {
    writeFileSync(work('a.csv'), '');
    await grants.grant('read', [work('a.csv')]);
    await expect(createPathGrants({ paths }).require(work('a.csv'), 'read')).rejects.toMatchObject(notChosen);
  });

  describe("links can't widen a grant", () => {
    it('a link chosen and then pointed elsewhere', async ({ skip }) => {
      const [target, secret, link] = [work('target.csv'), path.join(root, 'secret.txt'), work('link.csv')];
      writeFileSync(target, 'id\n');
      writeFileSync(secret, 'token');
      symlinkOrSkip(target, link, skip);
      await grants.grant('read', [link]);
      await expect(grants.require(link, 'read')).resolves.toBe(target);
      unlinkSync(link);
      symlinkSync(secret, link);
      await expect(grants.require(link, 'read')).rejects.toMatchObject(notChosen);
    });

    it("a chosen path's folder swapped for a link to another folder", async ({ skip }) => {
      const other = path.join(root, 'other');
      mkdirSync(other);
      mkdirSync(work('exports'));
      await grants.grant('write', [work('exports', 'a.csv')]);
      renameSync(work('exports'), work('exports-old'));
      symlinkOrSkip(other, work('exports'), skip);
      await expect(grants.require(work('exports', 'a.csv'), 'write')).rejects.toMatchObject(notChosen);
    });

    it('a chosen folder swapped for a link to another folder', async ({ skip }) => {
      const other = path.join(root, 'other');
      mkdirSync(other);
      mkdirSync(work('exports'));
      await grants.grant('folder', [work('exports')]);
      renameSync(work('exports'), work('exports-old'));
      symlinkOrSkip(other, work('exports'), skip);
      await expect(grants.require(work('exports'), 'folder')).rejects.toMatchObject(notChosen);
    });

    it('a link to a chosen file leads to that file, but not its siblings', async ({ skip }) => {
      writeFileSync(work('a.csv'), 'mine');
      writeFileSync(work('b.csv'), 'sibling');
      await grants.grant('read', [work('a.csv')]);
      symlinkOrSkip(work(), path.join(root, 'alias'), skip);
      await expect(grants.require(path.join(root, 'alias', 'a.csv'), 'read')).resolves.toBe(work('a.csv'));
      await expect(grants.require(path.join(root, 'alias', 'b.csv'), 'read')).rejects.toMatchObject(
        notChosen,
      );
    });

    it("a save through a dangling link is granted, and checked, as the link's target", async ({ skip }) => {
      mkdirSync(work('out'));
      symlinkOrSkip(work('out', 'target.csv'), work('export.csv'), skip);
      await grants.grant('write', [work('export.csv')]);
      await expect(grants.require(work('export.csv'), 'write')).resolves.toBe(work('out', 'target.csv'));
      // So one into the data folder is refused there, though nothing is there yet.
      symlinkSync(path.join(paths.dataDir, 'core.db'), work('innocent.csv'));
      await grants.grant('write', [work('innocent.csv')]);
      await expect(grants.require(work('innocent.csv'), 'write')).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'appData' },
      });
    });
  });

  it.runIf(process.platform === 'darwin')(
    'matches a chosen file by another path to its folder (a firmlink), and nothing else there',
    async ({ skip }) => {
      const firmlinked = (target: string) => path.join('/System/Volumes/Data', target);
      if (!existsSync(firmlinked(root))) skip('no firmlinked Data volume here');
      writeFileSync(work('a.csv'), 'mine');
      writeFileSync(work('b.csv'), 'sibling');
      await grants.grant('read', [work('a.csv')]);
      await expect(grants.require(firmlinked(work('a.csv')), 'read')).resolves.toBe(
        firmlinked(work('a.csv')),
      );
      await expect(grants.require(firmlinked(work('b.csv')), 'read')).rejects.toMatchObject(notChosen);
    },
  );
});

// Re-check of #106 (ROB-121): a link on the way is checked before it is followed, so a link to / can't lead a granted
// name into /net/<host>/…, where the automounter would mount the host.
describe('links into a network or system location', () => {
  const leadsAway = {
    ...notChosen,
    message: "people.csv leads to a network or system location that wasn't chosen",
  };

  const linkOrSkip = useLinksOut();

  it.skipIf(process.platform === 'win32')(
    'a link to / followed by net/<host>/… is refused before anything under /net is touched',
    async ({ skip }) => {
      writeFileSync(work('people.csv'), 'id\n');
      await grants.grant('read', [work('people.csv')]);
      linkOrSkip('/', path.join(root, 'disk'), skip);
      clearTouched();
      await expect(
        grants.require(path.join(root, 'disk', 'net', 'evil', 's', 'people.csv'), 'read'),
      ).rejects.toMatchObject(leadsAway);
      expect(offLimits()).toEqual([]);
      expect(touchedPaths(fsPromises).filter(underNet)).toEqual([]);
    },
  );

  it.runIf(process.platform !== 'win32')('a path under /proc/ is refused without I/O', async () => {
    writeFileSync(work('people.csv'), 'id\n');
    await grants.grant('read', [work('people.csv')]);
    clearTouched();
    await expect(grants.require('/proc/self/root/net/evil/s/people.csv', 'read')).rejects.toMatchObject(
      leadsAway,
    );
    expect(touchedPaths(fsPromises)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')(
    'a granted file reached through a link into a granted remote location still resolves',
    async ({ skip }) => {
      // This test's fs finds nothing under /net (as a share not mounted yet), so the grant is the path as chosen.
      await grants.grant('read', ['/net/nas/s/people.csv']);
      writeFileSync(work('people.csv'), 'id\n');
      await grants.grant('read', [work('people.csv')]);
      linkOrSkip('/net/nas', path.join(root, 'nas'), skip);
      linkOrSkip('/net/evil', path.join(root, 'evil'), skip);
      clearTouched();
      await expect(grants.require(path.join(root, 'evil', 's', 'people.csv'), 'read')).rejects.toMatchObject(
        leadsAway,
      );
      // The read grant there allows nothing to write.
      await expect(grants.require(path.join(root, 'nas', 's', 'people.csv'), 'write')).rejects.toMatchObject(
        notChosen,
      );
      expect(offLimits()).toEqual([]);
      await expect(grants.require(path.join(root, 'nas', 's', 'people.csv'), 'read')).resolves.toBe(
        '/net/nas/s/people.csv',
      );
    },
  );
});

describe('a grant lasts an hour from the choice', () => {
  const start = Date.parse('2026-10-19T10:00:00.000Z');

  it('allows any number of calls in that hour, then ends; choosing again starts it again', async () => {
    const clock = { now: start };
    grants = createPathGrants({ paths, now: () => new Date(clock.now) });
    writeFileSync(work('a.csv'), '');
    await grants.grant('read', [work('a.csv')]);
    clock.now = start + PATH_GRANT_MS - 1;
    await expect(grants.require(work('a.csv'), 'read')).resolves.toBe(work('a.csv'));
    await expect(grants.require(work('a.csv'), 'read')).resolves.toBe(work('a.csv'));
    clock.now = start + PATH_GRANT_MS;
    await expect(grants.require(work('a.csv'), 'read')).rejects.toMatchObject(notChosen);
    await grants.grant('read', [work('a.csv')]);
    await expect(grants.require(work('a.csv'), 'read')).resolves.toBe(work('a.csv'));
  });

  it(`keeps at most ${PATH_GRANTS_MAX}, dropping the oldest`, async () => {
    const files = Array.from({ length: PATH_GRANTS_MAX + 1 }, (_, index) => work(`${index}.csv`));
    await grants.grant('write', files);
    await expect(grants.require(files[0]!, 'write')).rejects.toMatchObject(notChosen);
    await expect(grants.require(files[1]!, 'write')).resolves.toBe(files[1]);
    await expect(grants.require(files.at(-1)!, 'write')).resolves.toBe(files.at(-1));
    // Choosing one again makes it the newest.
    await grants.grant('write', [files[1]!]);
    await grants.grant('write', [work('new.csv')]);
    await expect(grants.require(files[1]!, 'write')).resolves.toBe(files[1]);
    await expect(grants.require(files[2]!, 'write')).rejects.toMatchObject(notChosen);
  });
});

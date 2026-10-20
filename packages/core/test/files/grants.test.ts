import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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

import type { WorkspaceState } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSqlFiles, type SqlFiles } from '#core/files';
import {
  couldMatch,
  createSqlFileGrants,
  GRANT_DAYS,
  remoteAllowed,
  resolveChosenFile,
} from '#core/files/grants';
import { remoteLocation } from '#core/files/paths';
import { silentLogger } from '#core/server/logger';
import type { CorePaths } from '#core/services';
import { createMemoryStore } from '#core/store/memory';
import { createSqliteStore } from '#core/store/sqlite';
import type { AppStore } from '#core/store/types';
import { clearTouched, offLimits, symlinkOrSkip, touchedPaths, underNet, useLinksOut } from './fs-guard';

vi.mock('node:fs/promises', async (original) => (await import('./fs-guard')).guardedFs(await original()));

// ROB-89: sqlFiles.* touch only the files the user chose (main's grants), by real path or folder identity, for 90
// days from their last use, across restarts; links can't widen a grant, and sqlFiles.forget ends them.

let root: string;
let paths: CorePaths;
let store: AppStore;
let files: SqlFiles;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'sql-grants-')));
  paths = {
    dataDir: path.join(root, 'data'),
    tempDir: path.join(root, 'temp'),
    logsDir: path.join(root, 'logs'),
  };
  for (const dir of [paths.dataDir, paths.tempDir, paths.logsDir, path.join(root, 'work')]) mkdirSync(dir);
  store = createMemoryStore();
  files = createSqlFiles({ paths, logger: silentLogger, store });
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const work = (...names: string[]) => path.join(root, 'work', ...names);
const utf8 = { encoding: 'utf8', eol: 'lf' } as const;
const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };

describe('SQL file grants', () => {
  it('refuses a file the user never chose for read, write and stat, and writes nothing', async () => {
    const secret = path.join(root, 'id_ed25519');
    writeFileSync(secret, 'PRIVATE KEY');
    await expect(files.read(secret)).rejects.toMatchObject(notChosen);
    await expect(files.write({ path: secret, text: 'x', ...utf8, expect: 'any' })).rejects.toMatchObject(
      notChosen,
    );
    expect(readFileSync(secret, 'utf8')).toBe('PRIVATE KEY');
    const created = work('new.sql');
    await expect(files.write({ path: created, text: 'x', ...utf8, expect: 'new' })).rejects.toMatchObject(
      notChosen,
    );
    expect(existsSync(created)).toBe(false);
    expect(await files.stat([secret])).toEqual([{ path: secret, exists: false }]);
  });

  it('reads, writes and stats a file chosen in the open dialog', async () => {
    const file = work('orders.sql');
    writeFileSync(file, 'select 1;\n');
    await files.grant([file]);
    const read = await files.read(file);
    expect(read.text).toBe('select 1;\n');
    expect(await files.write({ ...read, text: 'select 2;\n', expect: { hash: read.hash } })).toMatchObject({
      status: 'written',
    });
    expect(await files.stat([file])).toMatchObject([{ path: file, exists: true }]);
  });

  it('creates a file chosen in the save dialog, and saves it again after the atomic rename', async () => {
    const file = work('new.sql');
    await files.grant([file]);
    await files.write({ path: file, text: 'a\n', ...utf8, expect: 'any' });
    const read = await files.read(file);
    await files.write({ ...read, text: 'b\n', expect: { hash: read.hash } });
    expect(readFileSync(file, 'utf8')).toBe('b\n');
  });

  it('grants only those files, and only absolute paths', async () => {
    const [chosen, sibling] = [work('a.sql'), work('b.sql')];
    for (const file of [chosen, sibling]) writeFileSync(file, '');
    await files.grant([chosen, 'b.sql', '../work/b.sql']);
    await expect(files.read(chosen)).resolves.toMatchObject({ path: chosen });
    await expect(files.read(sibling)).rejects.toMatchObject(notChosen);
  });

  it('grants only .sql files, by the real path: not a key picked elsewhere, not a .sql link to one', async ({
    skip,
  }) => {
    const key = path.join(root, 'id_ed25519');
    writeFileSync(key, 'PRIVATE KEY');
    await files.grant([key]);
    await expect(files.read(key)).rejects.toMatchObject(notChosen);
    symlinkOrSkip(key, work('notes.sql'), skip);
    await files.grant([work('notes.sql')]);
    await expect(files.read(work('notes.sql'))).rejects.toMatchObject(notChosen);
    await expect(
      files.write({ path: work('notes.sql'), text: 'x', ...utf8, expect: 'any' }),
    ).rejects.toMatchObject(notChosen);
    expect(readFileSync(key, 'utf8')).toBe('PRIVATE KEY');
    expect(store.sqlFileGrants.named('id_ed25519')).toEqual([]);
  });

  it('refuses an OS-opened .sql link to another file, also where an earlier build granted its target (L1)', async ({
    skip,
  }) => {
    const keys = path.join(root, 'authorized_keys');
    writeFileSync(keys, 'ssh-ed25519 AAAA');
    symlinkOrSkip(keys, work('notes.sql'), skip);
    // Main checks the name the OS opened (notes.sql); the core grants the real path, which isn't .sql.
    await files.grant([work('notes.sql')]);
    expect(store.sqlFileGrants.named('authorized_keys')).toEqual([]);
    // The grant this branch's first build recorded for it, before grants needed .sql.
    store.sqlFileGrants.put({ path: keys, folderId: null, openedAt: new Date().toISOString() });
    await expect(files.read(work('notes.sql'))).rejects.toMatchObject(notChosen);
    await expect(files.read(keys)).rejects.toMatchObject(notChosen);
    await expect(files.write({ path: keys, text: 'x', ...utf8, expect: 'any' })).rejects.toMatchObject(
      notChosen,
    );
    expect(readFileSync(keys, 'utf8')).toBe('ssh-ed25519 AAAA');
  });

  it("still refuses the app's own folders for a file the user chose", async () => {
    const inside = path.join(paths.dataDir, 'x.sql');
    writeFileSync(inside, '');
    await files.grant([inside]);
    await expect(files.read(inside)).rejects.toMatchObject({ data: { reason: 'appData' } });
  });

  it('keeps grants across a restart (the store), for restored tabs and recent files', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sql-grants-db-'));
    try {
      const file = work('monthly.sql');
      writeFileSync(file, 'select 1;\n');
      const first = createSqliteStore(path.join(dir, 'suite.db'));
      await createSqlFiles({ paths, logger: silentLogger, store: first }).grant([file]);
      first.close();
      const reopened = createSqliteStore(path.join(dir, 'suite.db'));
      try {
        const restarted = createSqlFiles({ paths, logger: silentLogger, store: reopened });
        await expect(restarted.read(file)).resolves.toMatchObject({ text: 'select 1;\n' });
        await expect(restarted.read(work('other.sql'))).rejects.toMatchObject(notChosen);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("links can't widen a grant", () => {
    it('a link chosen and then pointed elsewhere', async ({ skip }) => {
      const [target, secret, link] = [work('target.sql'), path.join(root, 'secret.txt'), work('link.sql')];
      writeFileSync(target, 'select 1;\n');
      writeFileSync(secret, 'token');
      symlinkOrSkip(target, link, skip);
      await files.grant([link]);
      await expect(files.read(link)).resolves.toMatchObject({ path: link, text: 'select 1;\n' });
      unlinkSync(link);
      symlinkSync(secret, link);
      await expect(files.read(link)).rejects.toMatchObject(notChosen);
      await expect(files.write({ path: link, text: 'x', ...utf8, expect: 'any' })).rejects.toMatchObject(
        notChosen,
      );
      expect(readFileSync(secret, 'utf8')).toBe('token');
    });

    it("a chosen file's folder swapped for a link to another folder", async ({ skip }) => {
      const other = path.join(root, 'other');
      mkdirSync(other);
      writeFileSync(path.join(other, 'a.sql'), 'theirs');
      mkdirSync(work('queries'));
      writeFileSync(work('queries', 'a.sql'), 'mine');
      await files.grant([work('queries', 'a.sql')]);
      renameSync(work('queries'), work('queries-old'));
      symlinkOrSkip(other, work('queries'), skip);
      await expect(files.read(work('queries', 'a.sql'))).rejects.toMatchObject(notChosen);
    });

    it('a link to a chosen file reads that file, but not its siblings', async ({ skip }) => {
      const file = work('a.sql');
      writeFileSync(file, 'mine');
      writeFileSync(work('b.sql'), 'sibling');
      await files.grant([file]);
      symlinkOrSkip(work(), path.join(root, 'alias'), skip);
      await expect(files.read(path.join(root, 'alias', 'a.sql'))).resolves.toMatchObject({ text: 'mine' });
      await expect(files.read(path.join(root, 'alias', 'b.sql'))).rejects.toMatchObject(notChosen);
    });

    it("saves through a dangling link to the link's target, checked as that file", async ({ skip }) => {
      mkdirSync(work('made'));
      symlinkOrSkip(work('made', 'target.sql'), work('new.sql'), skip);
      await files.grant([work('new.sql')]);
      await files.write({ path: work('new.sql'), text: 'select 1;\n', ...utf8, expect: 'new' });
      expect(readFileSync(work('made', 'target.sql'), 'utf8')).toBe('select 1;\n');
      expect(lstatSync(work('new.sql')).isSymbolicLink()).toBe(true);
      // So one into the data folder is refused there, though nothing is there yet.
      symlinkSync(path.join(paths.dataDir, 'x.sql'), work('innocent.sql'));
      await files.grant([work('innocent.sql')]);
      await expect(
        files.write({ path: work('innocent.sql'), text: 'x', ...utf8, expect: 'new' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'appData' } });
      expect(existsSync(path.join(paths.dataDir, 'x.sql'))).toBe(false);
    });
  });

  it.runIf(process.platform === 'darwin')(
    'matches a chosen file by another path to its folder (a firmlink), and nothing else there',
    async ({ skip }) => {
      const firmlinked = (target: string) => path.join('/System/Volumes/Data', target);
      if (!existsSync(firmlinked(root))) skip('no firmlinked Data volume here');
      writeFileSync(work('a.sql'), 'mine');
      writeFileSync(work('b.sql'), 'sibling');
      await files.grant([work('a.sql')]);
      await expect(files.read(firmlinked(work('a.sql')))).resolves.toMatchObject({ text: 'mine' });
      await expect(files.read(firmlinked(work('b.sql')))).rejects.toMatchObject(notChosen);
    },
  );

  it('forgets every grant except the files kept, also when kept through a link to their folder', async ({
    skip,
  }) => {
    const [kept, dropped] = [work('kept.sql'), work('dropped.sql')];
    for (const file of [kept, dropped]) writeFileSync(file, '');
    await files.grant([kept, dropped]);
    // A kept path must fit a grant by its text first (its name), so a link of another name keeps nothing.
    symlinkOrSkip(work(), path.join(root, 'alias'), skip);
    await files.forget([path.join(root, 'alias', 'kept.sql'), work('never.sql'), 'relative.sql']);
    await expect(files.read(kept)).resolves.toMatchObject({ path: kept });
    await expect(files.read(dropped)).rejects.toMatchObject(notChosen);
    await files.forget([]);
    await expect(files.read(kept)).rejects.toMatchObject(notChosen);
  });
});

describe('Clear recent files (sqlFiles.forget)', () => {
  const layout = {
    sidebarWidth: 240,
    rightPanel: { open: false, width: 320, view: null },
    bottomPanel: { open: false, height: 200, view: null },
  };
  /** A saved window whose query tabs are backed by `files` (database 1.x §6.2 payload `file`). */
  const windowWith = (windowId: string, files: string[]): WorkspaceState => ({
    windowId,
    activeApplet: 'database',
    database: {
      activeConnectionId: 'c1',
      connections: [
        {
          connectionId: 'c1',
          tabs: files.map((file, index) => ({
            id: `${windowId}-t${index}`,
            type: 'query',
            title: path.basename(file),
            connectionId: 'c1',
            pinned: false,
            payload: {
              file: { path: file, diskHash: 'a'.repeat(64), baseline: '0', encoding: 'utf8', eol: 'lf' },
            },
          })),
          activeTabId: null,
          database: null,
          schema: null,
        },
      ],
      layout,
    },
    applets: {},
    activeProject: null,
  });

  it("keeps the files of every window's saved tabs, so other windows and restored tabs keep saving (L3)", async () => {
    const [mine, theirs, closed, recentOnly] = [
      work('mine.sql'),
      work('theirs.sql'),
      work('closed.sql'),
      work('recent.sql'),
    ];
    await files.grant([mine, theirs, closed, recentOnly]);
    store.workspace.save(windowWith('w2', [theirs]));
    // A window saved before the last quit: its tabs come back on the next start.
    store.workspace.save(windowWith('w3', [closed]));
    // Window w1 asks, keeping its own file tab.
    await files.forget([mine]);
    for (const kept of [mine, theirs, closed])
      await expect(
        files.write({ path: kept, text: 'x', ...utf8, expect: 'any' }),
        kept,
      ).resolves.toMatchObject({
        status: 'written',
      });
    await expect(files.read(recentOnly)).rejects.toMatchObject(notChosen);
  });

  it('ignores saved tabs it cannot read a file from', async () => {
    const file = work('a.sql');
    await files.grant([file]);
    const odd = windowWith('w2', [file]);
    const [bucket] = odd.database.connections;
    bucket!.tabs = bucket!.tabs.map((tab) => ({ ...tab, payload: { file: { path: 7 } } }));
    store.workspace.save(odd);
    await files.forget([]);
    await expect(files.read(file)).rejects.toMatchObject(notChosen);
  });
});

describe(`grants expire ${GRANT_DAYS} days after the file's last use`, () => {
  const DAY = 24 * 60 * 60 * 1000;
  const start = Date.parse('2026-10-01T10:00:00.000Z');

  it('lasts while the file is used, and ends once it was not', async () => {
    const clock = { now: start };
    const grants = createSqlFileGrants({ store, now: () => new Date(clock.now) });
    const file = work('a.sql');
    await grants.grant([file]);
    clock.now = start + (GRANT_DAYS - 1) * DAY;
    await expect(grants.resolve(file, paths)).resolves.toMatchObject({ real: file });
    // That use started the 90 days again.
    clock.now = start + (2 * GRANT_DAYS - 2) * DAY;
    await expect(grants.resolve(file, paths)).resolves.toMatchObject({ real: file });
    clock.now += (GRANT_DAYS + 1) * DAY;
    await expect(grants.resolve(file, paths)).rejects.toMatchObject(notChosen);
  });

  it('drops expired grants from the store when the core starts', async () => {
    const clock = { now: start };
    await createSqlFileGrants({ store, now: () => new Date(clock.now) }).grant([work('a.sql')]);
    expect(store.sqlFileGrants.named('a.sql')).toHaveLength(1);
    clock.now = start + (GRANT_DAYS + 1) * DAY;
    createSqlFileGrants({ store, now: () => new Date(clock.now) });
    expect(store.sqlFileGrants.named('a.sql')).toEqual([]);
  });
});

// Re-check of #106 (ROB-121): a link on the way to a .sql file is checked before it is followed, so a link to / can't
// lead a granted name into /net/<host>/…, where the automounter would mount the host.
describe('links into a network or system location', () => {
  const linkOrSkip = useLinksOut();

  it.skipIf(process.platform === 'win32')(
    'a link to / followed by net/<host>/… is refused before anything under /net is touched',
    async ({ skip }) => {
      writeFileSync(work('query.sql'), 'select 1;\n');
      await files.grant([work('query.sql')]);
      linkOrSkip('/', path.join(root, 'disk'), skip);
      const input = path.join(root, 'disk', 'net', 'evil', 's', 'query.sql');
      clearTouched();
      await expect(files.read(input)).rejects.toMatchObject({
        ...notChosen,
        message: "query.sql leads to a network or system location that wasn't chosen",
      });
      expect(await files.stat([input])).toEqual([{ path: input, exists: false }]);
      await files.forget([input, work('query.sql')]);
      expect(offLimits()).toEqual([]);
      expect(touchedPaths(fsPromises).filter(underNet)).toEqual([]);
      await expect(files.read(work('query.sql'))).resolves.toMatchObject({ text: 'select 1;\n' });
    },
  );

  it.skipIf(process.platform === 'win32')(
    'a granted file reached through a link into a granted remote location still resolves',
    async ({ skip }) => {
      // This test's fs finds nothing under /net (as a share not mounted yet), so the grant is the path as chosen.
      const grants = createSqlFileGrants({ store });
      await grants.grant(['/net/nas/s/query.sql']);
      linkOrSkip('/net/nas', path.join(root, 'nas'), skip);
      linkOrSkip('/net/evil', path.join(root, 'evil'), skip);
      clearTouched();
      await expect(
        resolveChosenFile(path.join(root, 'evil', 's', 'query.sql'), { paths, grants }),
      ).rejects.toMatchObject(notChosen);
      expect(offLimits()).toEqual([]);
      await expect(
        resolveChosenFile(path.join(root, 'nas', 's', 'query.sql'), { paths, grants }),
      ).resolves.toMatchObject({ real: '/net/nas/s/query.sql' });
    },
  );
});

describe('remoteAllowed: where a link on the way may lead', () => {
  it("allows the remote locations of the grants' real and chosen paths, and nothing else", () => {
    const allowed = remoteAllowed(
      [{ path: '/net/NAS/s/a.csv' }, { path: '/w/b.csv', chosen: '/net/other/b.csv' }, { path: '/w/c.csv' }],
      'linux',
    );
    expect(allowed('net:nas')).toBe(true);
    expect(allowed('net:other')).toBe(true);
    expect(allowed('net:evil')).toBe(false);
    expect(remoteAllowed([{ path: 'C:\\w\\c.csv' }], 'win32')('unc:nas')).toBe(false);
    expect(remoteAllowed([{ path: '\\\\NAS\\s\\a.csv' }], 'win32')('unc:nas')).toBe(true);
  });
});

// Re-check of #106 (ROB-121): host names fold ASCII only. toLowerCase() makes the Kelvin sign (U+212A) a 'k', so a
// grant on one host would have matched a path on another.
describe('remoteLocation folds host names ASCII only', () => {
  const kelvin = '\u212Aelvin';

  it('keeps the Kelvin sign: a grant on host kelvin does not fit a path on host \u212Aelvin', () => {
    expect(remoteLocation(`\\\\${kelvin}\\s\\x`, 'win32')).toBe(`unc:${kelvin}`);
    expect(couldMatch(`\\\\${kelvin}\\s\\x`, [{ path: '\\\\kelvin\\s\\x' }], 'win32')).toBe(false);
    expect(remoteLocation(`/net/${kelvin}/s/x`, 'darwin')).toBe(`net:${kelvin}`);
    expect(couldMatch(`/net/${kelvin}/s/x`, [{ path: '/net/kelvin/s/x' }], 'darwin')).toBe(false);
    expect(remoteLocation('\\\\NAS\\s\\x', 'win32')).toBe('unc:nas');
    expect(remoteLocation('/net/NAS/s/x', 'linux')).toBe('net:nas');
  });
});

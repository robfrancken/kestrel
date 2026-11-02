import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import type { ServerDraft, WorkspaceState } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { createSavedPathGrants, expandHome, type SavedPathGrants } from '#core/files/saved-grants';
import { silentLogger } from '#core/server/logger';
import type { CorePaths } from '#core/services';
import type { SavedPathKind } from '#core/store/types';
import { connection, STORES, useStore } from '../store/fixtures';
import { clearTouched, offLimits, symlinkOrSkip, touchedPaths, underNet, useLinksOut } from './fs-guard';

vi.mock('node:fs/promises', async (original) => (await import('./fs-guard')).guardedFs(await original()));

// ROB-121: the core uses a saved database file, key or project folder only where the user chose it for that use in
// one of main's dialogs, by real path or folder identity, across restarts. Links can't widen a grant, the app's
// folders stay refused, and a network path no grant could match is refused before anything is touched. Existing
// users' connections and servers are granted once, on the first start after the upgrade; grants no record holds go.

const KINDS: SavedPathKind[] = ['database', 'key', 'project'];
const HINTS: Record<SavedPathKind, string> = {
  database: 'Edit the connection and choose the file with Browse…',
  key: 'Edit the connection or server and choose the key with Browse…',
  project: 'Choose the folder again (Locate… for a Project, Local folder… for a code run)',
  sync: 'Choose the folder again in Settings → Sync',
};
const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
const HOUR = 60 * 60 * 1000;

const server = (keyPath: string | null): ServerDraft => ({
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'key',
  keyPath,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
});

const hop = (keyFile: string | null) => ({
  alias: null,
  host: 'bastion.example.com',
  port: null,
  user: null,
  auth: 'key' as const,
  keyFile,
});

const layout = {
  sidebarWidth: 240,
  rightPanel: { open: false, width: 320, view: null },
  bottomPanel: { open: false, height: 200, view: null },
};

/** A saved window with one code tab whose target chip chose the local folder `folder`. */
const windowWithFolderTab = (windowId: string, folder: string): WorkspaceState => ({
  windowId,
  activeApplet: 'code',
  database: { activeConnectionId: null, connections: [], layout },
  applets: {
    code: {
      layout,
      data: {
        tabs: [
          {
            id: 't1',
            ref: { source: 'personal', scratchpadId: 's1' },
            title: 's1',
            target: { kind: 'folder', path: folder },
          },
        ],
        activeId: 't1',
      },
    },
  },
  activeProject: null,
});

/** A branch site whose run made the SQLite database `file` (local sites design §9.1). */
const branchSite = (file: string) => ({
  name: 'feature-x',
  slug: 'feature-x',
  rootPath: path.dirname(path.dirname(file)),
  projectId: null,
  environmentKey: null,
  phpSetting: '',
  processes: {},
  branch: {
    name: 'feature-x',
    slug: 'feature-x',
    ref: 'refs/heads/feature-x',
    head: { sha: 'a'.repeat(40), subject: 'The feature', fetchedAt: null },
    mainSiteId: 'main',
    worktreePath: path.dirname(path.dirname(file)),
    database: { engine: 'sqlite', name: 'database', connectionId: null, file, createdBy: 'sites' as const },
    run: null,
  },
});

describe('expandHome', () => {
  it('expands ~ to the home folder, resolves an absolute path, and refuses anything else (null)', () => {
    const home = path.resolve('/home/me');
    expect(expandHome('~/k', home)).toBe(path.join(home, 'k'));
    expect(expandHome('~\\k', home)).toBe(path.join(home, 'k'));
    expect(expandHome('~', home)).toBe(home);
    expect(expandHome('/a/../b/k', home)).toBe(path.resolve('/b/k'));
    for (const input of ['k', '%d/k', '~other/k', './k', ''])
      expect(expandHome(input, home), input).toBeNull();
  });
});

describe.each(STORES)('%s store: saved-path grants', (_name, make) => {
  const f = useStore(make);
  const clock = { now: 0 };
  let root: string;
  let home: string;
  let paths: CorePaths;
  let saved: SavedPathGrants;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'saved-grants-')));
    home = path.join(root, 'home');
    paths = {
      dataDir: path.join(root, 'data'),
      tempDir: path.join(root, 'temp'),
      logsDir: path.join(root, 'logs'),
    };
    for (const dir of [paths.dataDir, paths.tempDir, paths.logsDir, home, path.join(root, 'work')])
      mkdirSync(dir);
    clock.now = Date.parse('2026-10-19T10:00:00.000Z');
    saved = createSavedPathGrants({ store: f.store, paths, home, now: () => new Date(clock.now) });
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const work = (...names: string[]) => path.join(root, 'work', ...names);

  describe('require', () => {
    it('require refuses a path never granted, with notChosen', async () => {
      writeFileSync(work('id_work'), 'PRIVATE KEY');
      for (const kind of KINDS)
        await expect(saved.require(kind, work('id_work'))).rejects.toMatchObject({
          ...notChosen,
          message: withBrand("id_work wasn't chosen in {brand}"),
          hint: HINTS[kind],
        });
    });

    it('require accepts a granted path and returns its real path', async () => {
      writeFileSync(work('app.sqlite'), '');
      writeFileSync(path.join(home, 'db.sqlite'), '');
      mkdirSync(work('shop'));
      await saved.grant('database', [work('app.sqlite'), path.join(home, 'db.sqlite')]);
      await saved.grant('project', [work('shop')]);
      await expect(saved.require('database', work('app.sqlite'))).resolves.toBe(work('app.sqlite'));
      await expect(saved.require('database', '~/db.sqlite')).resolves.toBe(path.join(home, 'db.sqlite'));
      await expect(saved.require('project', work('shop'))).resolves.toBe(work('shop'));
      // Granted durably: a new core (the same store) still has them.
      await expect(
        createSavedPathGrants({ store: f.store, paths, home }).require('database', work('app.sqlite')),
      ).resolves.toBe(work('app.sqlite'));
    });

    it('a key grant does not serve database', async () => {
      writeFileSync(work('id_work'), 'PRIVATE KEY');
      await saved.grant('key', [work('id_work')]);
      await expect(saved.require('key', work('id_work'))).resolves.toBe(work('id_work'));
      for (const kind of ['database', 'project'] as const)
        await expect(saved.require(kind, work('id_work'))).rejects.toMatchObject({
          ...notChosen,
          hint: HINTS[kind],
        });
    });

    it('grants only absolute paths it can resolve, as main chose them', async ({ skip }) => {
      symlinkOrSkip(work('loop'), work('loop'), skip);
      await saved.grant('key', ['relative', '~/id_work', path.join(work('loop'), 'id'), work('id_ok')]);
      expect(f.store.savedPathGrants.all().map((grant) => grant.path)).toEqual([work('id_ok')]);
    });

    it('a link repointed after the grant is refused', async ({ skip }) => {
      const [target, secret, link] = [work('target.db'), path.join(root, 'secret.db'), work('link.db')];
      writeFileSync(target, '');
      writeFileSync(secret, '');
      symlinkOrSkip(target, link, skip);
      await saved.grant('database', [link]);
      // The link chosen by its own name leads to its target.
      await expect(saved.require('database', link)).resolves.toBe(target);
      unlinkSync(link);
      symlinkSync(secret, link);
      await expect(saved.require('database', link)).rejects.toMatchObject(notChosen);
    });

    it("a chosen file's folder swapped for a link to another folder is refused", async ({ skip }) => {
      mkdirSync(work('keys'));
      writeFileSync(work('keys', 'id'), 'mine');
      mkdirSync(path.join(root, 'other'));
      writeFileSync(path.join(root, 'other', 'id'), 'theirs');
      await saved.grant('key', [work('keys', 'id')]);
      rmSync(work('keys'), { recursive: true });
      symlinkOrSkip(path.join(root, 'other'), work('keys'), skip);
      await expect(saved.require('key', work('keys', 'id'))).rejects.toMatchObject(notChosen);
    });

    it('require refuses a UNC or /net path without touching fs', async () => {
      writeFileSync(work('id_work'), 'PRIVATE KEY');
      await saved.grant('key', [work('id_work')]);
      clearTouched();
      for (const input of [
        '/net/evil.example/s/id_work',
        '/tmp/../net/evil.example/s/id_work',
        '\\\\evil.example\\s\\id_work',
        '\\\\?\\UNC\\evil.example\\s\\id_work',
        '/elsewhere/other_key',
      ])
        await expect(saved.require('key', input), input).rejects.toMatchObject(notChosen);
      expect(touchedPaths(fsPromises)).toEqual([]);
    });

    it('require refuses a path inside the data folder even when granted (appData)', async () => {
      const inData = path.join(paths.dataDir, 'suite.db');
      writeFileSync(inData, '');
      await saved.grant('database', [inData]);
      await expect(saved.require('database', inData)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'appData' },
      });
    });

    it('refuses ~user, relative and %-token paths as never chosen', async () => {
      for (const input of ['~root/.ssh/id', 'id_work', '%d/.ssh/id'])
        await expect(saved.require('key', input), input).rejects.toMatchObject({
          ...notChosen,
          hint: HINTS.key,
        });
    });
  });

  // Re-check of #106 (ROB-121): a link on the way is checked before it is followed.
  describe('links into a network or system location', () => {
    const linkOrSkip = useLinksOut();
    const leadsAway = {
      ...notChosen,
      message: "people.db leads to a network or system location that wasn't chosen",
    };

    it.skipIf(process.platform === 'win32')(
      'a link to / followed by net/<host>/… is refused before anything under /net is touched',
      async ({ skip }) => {
        writeFileSync(work('people.db'), '');
        await saved.grant('database', [work('people.db')]);
        linkOrSkip('/', path.join(root, 'disk'), skip);
        clearTouched();
        await expect(
          saved.require('database', path.join(root, 'disk', 'net', 'evil', 's', 'people.db')),
        ).rejects.toMatchObject(leadsAway);
        expect(offLimits()).toEqual([]);
        expect(touchedPaths(fsPromises).filter(underNet)).toEqual([]);
      },
    );

    it.runIf(process.platform !== 'win32')('a path under /proc/ is refused without I/O', async () => {
      writeFileSync(work('people.db'), '');
      await saved.grant('database', [work('people.db')]);
      clearTouched();
      await expect(saved.require('database', '/proc/self/root/net/evil/s/people.db')).rejects.toMatchObject(
        leadsAway,
      );
      expect(touchedPaths(fsPromises)).toEqual([]);
    });

    it.skipIf(process.platform === 'win32')(
      'a granted file reached through a link into a granted remote location still resolves',
      async ({ skip }) => {
        // This test's fs finds nothing under /net (as a share not mounted yet), so the grant is the path as chosen.
        await saved.grant('database', ['/net/nas/s/people.db']);
        linkOrSkip('/net/nas', path.join(root, 'nas'), skip);
        linkOrSkip('/net/evil', path.join(root, 'evil'), skip);
        clearTouched();
        await expect(
          saved.require('database', path.join(root, 'evil', 's', 'people.db')),
        ).rejects.toMatchObject(leadsAway);
        expect(offLimits()).toEqual([]);
        await expect(saved.require('database', path.join(root, 'nas', 's', 'people.db'))).resolves.toBe(
          '/net/nas/s/people.db',
        );
      },
    );
  });

  describe('seed', () => {
    const linkOrSkip = useLinksOut();
    it("seed grants connections' and servers' paths once", async ({ skip }) => {
      // A SQLite file in the home folder, TLS files (one through a linked folder, as macOS /tmp → /private/tmp) and
      // one key that a hop and a server both hold.
      writeFileSync(path.join(home, 'db.sqlite'), '');
      mkdirSync(path.join(home, '.ssh'));
      writeFileSync(path.join(home, '.ssh', 'id_work'), 'PRIVATE KEY');
      mkdirSync(path.join(root, 'tls'));
      writeFileSync(path.join(root, 'tls', 'ca.pem'), 'CA');
      writeFileSync(path.join(root, 'tls', 'client.pem'), 'CERT');
      symlinkOrSkip(path.join(root, 'tls'), path.join(root, 'linked-tls'), skip);
      f.store.connections.save(connection('c1', { engine: 'sqlite', file: '~/db.sqlite' }));
      f.store.connections.save(
        connection('c2', {
          ssl: {
            mode: 'verify-full',
            caFile: path.join(root, 'tls', 'ca.pem'),
            certFile: path.join(root, 'linked-tls', 'client.pem'),
            keyFile: null,
          },
          ssh: { hops: [hop('~/.ssh/id_work')] },
        }),
      );
      f.store.servers.insert(server('~/.ssh/id_work'));
      expect(saved.snapshotSeed()).toBe(true);
      expect(await saved.seed()).toBe(4);
      expect(saved.snapshotSeed()).toBe(false);
      expect(await saved.seed()).toBe(0);
      await expect(saved.require('database', '~/db.sqlite')).resolves.toBe(path.join(home, 'db.sqlite'));
      await expect(saved.require('key', path.join(root, 'tls', 'ca.pem'))).resolves.toBe(
        path.join(root, 'tls', 'ca.pem'),
      );
      await expect(saved.require('key', path.join(root, 'linked-tls', 'client.pem'))).resolves.toBe(
        path.join(root, 'tls', 'client.pem'),
      );
      await expect(saved.require('key', '~/.ssh/id_work')).resolves.toBe(path.join(home, '.ssh', 'id_work'));
      // Each for the kind its record holds it as.
      await expect(saved.require('database', '~/.ssh/id_work')).rejects.toMatchObject(notChosen);
    });

    it('seed skips network paths and paths that do not resolve', async ({ skip }) => {
      symlinkOrSkip(work('loop'), work('loop'), skip);
      linkOrSkip('/net/nas', work('nas'), skip);
      f.store.connections.save(connection('c1', { engine: 'sqlite', file: '/net/nas/s/db.sqlite' }));
      f.store.connections.save(
        connection('c2', {
          ssl: {
            mode: 'require',
            caFile: path.join(work('loop'), 'ca.pem'),
            certFile: 'relative.pem',
            keyFile: '%d/client.key',
          },
          ssh: { hops: [hop(work('nas', 'id'))] },
        }),
      );
      f.store.servers.insert(server('\\\\nas\\s\\id'));
      clearTouched();
      saved.snapshotSeed();
      expect(await saved.seed()).toBe(0);
      expect(f.store.savedPathGrants.all()).toEqual([]);
      // None of them can ever be granted, so none is left to retry.
      expect(f.store.savedPathGrants.pendingSeed()).toEqual([]);
      expect(offLimits()).toEqual([]);
      expect(touchedPaths(fsPromises).filter(underNet)).toEqual([]);
    });

    it('seed grants nothing before the snapshot', async () => {
      writeFileSync(path.join(home, 'db.sqlite'), '');
      f.store.connections.save(connection('c1', { engine: 'sqlite', file: '~/db.sqlite' }));
      expect(await saved.seed()).toBe(0);
      await expect(saved.require('database', '~/db.sqlite')).rejects.toMatchObject(notChosen);
    });

    // ROB-121, the security review of #115: calls are served once the seed is done or SEED_WAIT_MS has passed, so a
    // compromised renderer can save a path while a slow seed runs. The seed grants only the list fixed before that.
    it('a path saved after the snapshot is never seeded, also after a restart', async () => {
      writeFileSync(path.join(home, 'db.sqlite'), '');
      writeFileSync(work('planted.db'), '');
      writeFileSync(work('id_planted'), 'PRIVATE KEY');
      f.store.connections.save(connection('c1', { engine: 'sqlite', file: '~/db.sqlite' }));
      expect(saved.snapshotSeed()).toBe(true);
      f.store.connections.save(connection('c1', { engine: 'sqlite', file: work('planted.db') }));
      f.store.connections.save(
        connection('c2', {
          ssl: { mode: 'require', caFile: null, certFile: null, keyFile: work('id_planted') },
        }),
      );
      expect(await saved.seed()).toBe(1);
      // A restart: a new core on the same store.
      const restarted = createSavedPathGrants({ store: f.store, paths, home });
      expect(restarted.snapshotSeed()).toBe(false);
      expect(await restarted.seed()).toBe(0);
      expect(f.store.savedPathGrants.all().map((grant) => grant.path)).toEqual([
        path.join(home, 'db.sqlite'),
      ]);
      await expect(restarted.require('database', work('planted.db'))).rejects.toMatchObject(notChosen);
      await expect(restarted.require('key', work('id_planted'))).rejects.toMatchObject(notChosen);
    });

    it('a seed that throws midway resumes the rest of its list at the next start, never the live records', async () => {
      writeFileSync(path.join(home, 'db.sqlite'), '');
      for (const name of ['id_a', 'id_b', 'id_new', 'planted.db']) writeFileSync(work(name), name);
      f.store.connections.save(
        connection('c1', {
          engine: 'sqlite',
          file: '~/db.sqlite',
          ssh: { hops: [hop(work('id_a')), hop(work('id_b'))] },
        }),
      );
      // The store fails on one grant (a quit mid-seed leaves the same state). The paths resolve together, so it fails
      // by path: the others are already under way and finish.
      const put = f.store.savedPathGrants.put.bind(f.store.savedPathGrants);
      const failing = vi.spyOn(f.store.savedPathGrants, 'put').mockImplementation((grant) => {
        if (grant.path === work('id_a')) throw new Error('disk I/O error');
        put(grant);
      });
      expect(saved.snapshotSeed()).toBe(true);
      await expect(saved.seed()).rejects.toThrow('disk I/O error');
      failing.mockRestore();
      expect(f.store.savedPathGrants.pendingSeed()).toEqual([{ kind: 'key', path: work('id_a') }]);
      // Meanwhile the records change: a hop's key is swapped and a connection is added.
      f.store.connections.save(
        connection('c1', {
          engine: 'sqlite',
          file: '~/db.sqlite',
          ssh: { hops: [hop(work('id_new')), hop(work('id_b'))] },
        }),
      );
      f.store.connections.save(connection('c2', { engine: 'sqlite', file: work('planted.db') }));
      const restarted = createSavedPathGrants({ store: f.store, paths, home });
      expect(restarted.snapshotSeed()).toBe(false);
      expect(await restarted.seed()).toBe(1);
      expect(f.store.savedPathGrants.pendingSeed()).toEqual([]);
      expect(await restarted.seed()).toBe(0);
      await expect(restarted.require('database', '~/db.sqlite')).resolves.toBe(path.join(home, 'db.sqlite'));
      for (const key of [work('id_a'), work('id_b')])
        await expect(restarted.require('key', key)).resolves.toBe(key);
      await expect(restarted.require('key', work('id_new'))).rejects.toMatchObject(notChosen);
      await expect(restarted.require('database', work('planted.db'))).rejects.toMatchObject(notChosen);
    });

    it('a path whose grant fails stays for the next start, and the others are granted', async () => {
      writeFileSync(work('id_a'), 'A');
      writeFileSync(work('id_b'), 'B');
      f.store.connections.save(connection('c1', { ssh: { hops: [hop(work('id_a')), hop(work('id_b'))] } }));
      const warn = vi.fn();
      // The clock fails once, for the first path resolved: the paths resolve together, so either may be that one.
      let reads = 0;
      const flaky = createSavedPathGrants({
        store: f.store,
        paths,
        home,
        logger: { ...silentLogger, warn },
        now: () => {
          if (++reads === 1) throw new Error(`clock for ${work('id_a')}`);
          return new Date(clock.now);
        },
      });
      expect(flaky.snapshotSeed()).toBe(true);
      expect(await flaky.seed()).toBe(1);
      const left = f.store.savedPathGrants.pendingSeed();
      expect(left).toHaveLength(1);
      expect([work('id_a'), work('id_b')]).toContain(left[0]?.path);
      // Logged without the path, which may be anything.
      expect(warn).toHaveBeenCalledExactlyOnceWith('A saved path could not be granted', {
        kind: 'key',
        name: 'Error',
      });
      expect(await flaky.seed()).toBe(1);
      expect(f.store.savedPathGrants.pendingSeed()).toEqual([]);
      for (const key of [work('id_a'), work('id_b')])
        await expect(flaky.require('key', key)).resolves.toBe(key);
    });

    // #115's review: the paths resolve a few at a time, so one on a hung mount holds up only its own turn.
    it('a path whose resolve never settles does not stop the others being granted', async () => {
      mkdirSync(work('hung'));
      writeFileSync(work('hung', 'id_hung'), 'PRIVATE KEY');
      const keys = ['id_1', 'id_2', 'id_3', 'id_4', 'id_5'].map((name) => work(name));
      for (const key of keys) writeFileSync(key, 'PRIVATE KEY');
      // First on the list: one at a time, it would hold up all the others.
      f.store.connections.save(
        connection('c1', { ssh: { hops: [hop(work('hung', 'id_hung')), ...keys.map((key) => hop(key))] } }),
      );
      // Its folder doesn't answer, as on a hung mount, until the test lets it.
      const lstat = vi.mocked(fsPromises.lstat) as unknown as Mock<
        (file: unknown, ...rest: unknown[]) => Promise<unknown>
      >;
      const guarded = lstat.getMockImplementation()!;
      let answer = (): void => {};
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      lstat.mockImplementation(async (file, ...rest) => {
        if (path.resolve(String(file)).startsWith(work('hung'))) await answered;
        return guarded(file, ...rest);
      });
      try {
        expect(saved.snapshotSeed()).toBe(true);
        const seeding = saved.seed();
        await vi.waitFor(
          () =>
            expect(f.store.savedPathGrants.pendingSeed()).toEqual([
              { kind: 'key', path: work('hung', 'id_hung') },
            ]),
          { timeout: 4000 },
        );
        for (const key of keys) await expect(saved.require('key', key)).resolves.toBe(key);
        answer();
        expect(await seeding).toBe(6);
        expect(f.store.savedPathGrants.pendingSeed()).toEqual([]);
      } finally {
        answer();
        lstat.mockImplementation(guarded);
      }
    });

    it('a saved path that is not text skips only itself, and the sweep still runs', async () => {
      writeFileSync(path.join(home, 'db.sqlite'), '');
      f.store.connections.save(connection('c1', { engine: 'sqlite', file: '~/db.sqlite' }));
      // Records come back from the store unvalidated: a key path left out, and one that is a number.
      f.store.connections.save(
        connection('c2', { ssh: { hops: [hop(undefined as never), hop(7 as never)] } }),
      );
      f.store.servers.insert(server(7 as never));
      saved.snapshotSeed();
      expect(await saved.seed()).toBe(1);
      f.store.savedPathGrants.put({
        kind: 'key',
        path: '/keys/old',
        chosen: '/keys/old',
        folderId: null,
        chosenAt: '2026-01-01T00:00:00.000Z',
      });
      expect(saved.sweep()).toBe(1);
      expect(f.store.savedPathGrants.all().map((grant) => grant.path)).toEqual([
        path.join(home, 'db.sqlite'),
      ]);
    });

    it('a record the seed cannot list still consumes the marker, and grants nothing', async () => {
      writeFileSync(path.join(home, 'db.sqlite'), '');
      f.store.connections.save(connection('c1', { engine: 'sqlite', file: '~/db.sqlite' }));
      const warn = vi.fn();
      const logged = createSavedPathGrants({
        store: f.store,
        paths,
        home,
        logger: { ...silentLogger, warn },
      });
      // A corrupt legacy record: listing it throws.
      const list = vi.spyOn(f.store.connections, 'list').mockImplementation(() => {
        throw new TypeError(`corrupt record for ${work('id_a')}`);
      });
      expect(logged.snapshotSeed()).toBe(true);
      list.mockRestore();
      // Logged by the error's name only.
      expect(warn).toHaveBeenCalledExactlyOnceWith('The saved paths could not be listed for the seed', {
        name: 'TypeError',
      });
      expect(f.store.savedPathGrants.pendingSeed()).toEqual([]);
      expect(await logged.seed()).toBe(0);
      expect(f.store.savedPathGrants.all()).toEqual([]);
      // The marker is gone: the next start seeds nothing, and the user picks again.
      expect(logged.snapshotSeed()).toBe(false);
      await expect(logged.require('database', '~/db.sqlite')).rejects.toMatchObject(notChosen);
    });

    it('seed ignores uiState', async () => {
      expect(saved.snapshotSeed()).toBe(true);
      expect(await saved.seed()).toBe(0);
      writeFileSync(path.join(home, 'db.sqlite'), '');
      f.store.connections.save(connection('c1', { engine: 'sqlite', file: '~/db.sqlite' }));
      // The renderer can write any uiState key (uiState.set): none of them runs the seed again.
      for (const key of [
        'core.migrations.savedPathGrants',
        'core.migrations.savedPathSeed',
        'core.migrations.confirmTagsToLadder',
      ])
        f.store.uiState.set(key, null);
      const restarted = createSavedPathGrants({ store: f.store, paths, home });
      expect(restarted.snapshotSeed()).toBe(false);
      expect(await restarted.seed()).toBe(0);
      await expect(saved.require('database', '~/db.sqlite')).rejects.toMatchObject(notChosen);
    });
  });

  describe('sweep', () => {
    const put = (kind: SavedPathKind, file: string, age: number, chosen = file) =>
      f.store.savedPathGrants.put({
        kind,
        path: file,
        chosen,
        folderId: null,
        chosenAt: new Date(clock.now - age).toISOString(),
      });

    it('sweep drops grants no record holds and keeps fresh picks', () => {
      put('key', '/keys/old', 2 * HOUR);
      put('key', '/keys/fresh', 10 * 60 * 1000);
      put('project', '/code/tab', 2 * HOUR);
      put('database', path.join(home, 'db.sqlite'), 2 * HOUR);
      put('key', path.join(home, 'db.sqlite'), 2 * HOUR);
      put('key', '/real/id_work', 2 * HOUR, '/keys/id_work');
      f.store.connections.save(connection('c1', { engine: 'sqlite', file: '~/db.sqlite' }));
      f.store.servers.insert(server('/keys/id_work'));
      f.store.workspace.save(windowWithFolderTab('w1', '/code/tab'));
      clearTouched();
      expect(saved.sweep()).toBe(2);
      // Compared as text: nothing on the disk is touched at start.
      expect(touchedPaths(fsPromises)).toEqual([]);
      expect(f.store.savedPathGrants.all().map((grant) => `${grant.kind} ${grant.path}`)).toEqual([
        `database ${path.join(home, 'db.sqlite')}`,
        'key /keys/fresh',
        'key /real/id_work',
        'project /code/tab',
      ]);
    });

    // #115's review: require's text check folds case where the file system does, so the sweep compares that way too.
    // A record holding ~/DB/app.sqlite keeps the grant chosen as …/db/app.sqlite there.
    it.for([
      ['darwin', true],
      ['win32', true],
      ['linux', false],
    ] as const)('on %s, sweep folds case as require does', ([platform, folds]) => {
      put('database', path.join(home, 'db', 'app.sqlite'), 2 * HOUR);
      put('key', '/real/id_work', 2 * HOUR, '/Keys/ID_work');
      f.store.connections.save(connection('c1', { engine: 'sqlite', file: '~/DB/app.sqlite' }));
      f.store.servers.insert(server('/keys/id_WORK'));
      const swept = createSavedPathGrants({
        store: f.store,
        paths,
        home,
        platform,
        now: () => new Date(clock.now),
      });
      clearTouched();
      expect(swept.sweep()).toBe(folds ? 0 : 2);
      expect(touchedPaths(fsPromises)).toEqual([]);
      expect(f.store.savedPathGrants.all()).toHaveLength(folds ? 2 : 0);
    });

    it("keeps a branch site's SQLite file while the site holds it (the review of #270)", () => {
      const file = work('feature-x', 'database', 'database.sqlite');
      put('database', file, 2 * HOUR);
      f.store.sites.insert(branchSite(file));
      expect(saved.sweep()).toBe(0);
    });
  });

  // The review of #270: removing a branch site takes its SQLite file's grant at once, not an hour later.
  describe('revoke', () => {
    const put = (kind: SavedPathKind, file: string, chosen = file) =>
      f.store.savedPathGrants.put({
        kind,
        path: file,
        chosen,
        folderId: null,
        chosenAt: new Date(clock.now).toISOString(),
      });

    it('drops the grant of a path no record holds, however fresh, by its real or chosen path', () => {
      put('database', '/real/feature-x.sqlite', work('feature-x.sqlite'));
      put('database', work('other.sqlite'));
      put('key', work('feature-x.sqlite'));
      clearTouched();
      expect(saved.revoke('database', work('feature-x.sqlite'))).toBe(1);
      expect(saved.revoke('database', '/real/feature-x.sqlite')).toBe(0);
      // Compared as text, as the sweep does: the file may be gone already.
      expect(touchedPaths(fsPromises)).toEqual([]);
      expect(f.store.savedPathGrants.all().map((grant) => `${grant.kind} ${grant.path}`)).toEqual([
        `database ${work('other.sqlite')}`,
        `key ${work('feature-x.sqlite')}`,
      ]);
    });

    it('keeps the grant while another record holds the path', () => {
      const file = work('feature-x', 'database', 'database.sqlite');
      put('database', file);
      // Quick connect saved a connection for the branch's file: it still opens it.
      f.store.connections.save(connection('c1', { engine: 'sqlite', file }));
      expect(saved.revoke('database', file)).toBe(0);
      expect(f.store.savedPathGrants.all()).toHaveLength(1);
    });
  });
});

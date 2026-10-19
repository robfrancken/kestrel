import { execFileSync } from 'node:child_process';
import { closeSync, constants, mkdirSync, openSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { ExternalSource } from '@suite/contracts';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { describe, expect, it, vi } from 'vitest';

import { createSqlFileGrants } from '#core/files/grants';
import { createHashCache } from '#core/files/hash-cache';
import { readSqlFile } from '#core/files/read';
import { importEnvironment, macosAsksFirst } from '#core/importers/paths';
import { detectSources, IMPORTERS, readSource } from '#core/importers/registry';
import { readInWorker } from '#core/importers/source-file';
import type { ImportEnvironment, Importer } from '#core/importers/types';
import { createMemoryStore } from '#core/store/memory';
import { beekeeperDb, fixture, place, tempDir } from './helpers';

/** Every file an importer asked to read, in the order asked. */
const touched = vi.hoisted((): string[] => []);
vi.mock('#core/importers/source-file', async (original) => {
  const actual = await original<typeof import('#core/importers/source-file')>();
  return {
    ...actual,
    readSourceFile: (file: string, maxBytes?: number) => {
      touched.push(file);
      return actual.readSourceFile(file, maxBytes);
    },
    copySourceFile: (file: string, to: string, maxBytes: number) => {
      touched.push(file);
      return actual.copySourceFile(file, to, maxBytes);
    },
  };
});

const TABLEPLUS = fixture('tableplus', 'Connections.plist');
const DBEAVER = fixture('dbeaver', 'data-sources.json');
const SEQUEL_ACE = fixture('sequel-ace', 'Favorites.plist');

/** Where each source keeps its data, relative to the home directory, per OS (null = the app doesn't run there). */
const LOCATIONS: Record<'darwin' | 'linux' | 'win32', Record<ExternalSource, string | null>> = {
  darwin: {
    tableplus: 'Library/Application Support/com.tinyapp.TablePlus/Data/Connections.plist',
    dbeaver: 'Library/DBeaverData/workspace6/General/.dbeaver/data-sources.json',
    beekeeper: 'Library/Application Support/beekeeper-studio/app.db',
    sequelAce:
      'Library/Containers/com.sequel-ace.sequel-ace/Data/Library/Application Support/Sequel Ace/Data/Favorites.plist',
  },
  linux: {
    tableplus: null,
    dbeaver: '.local/share/DBeaverData/workspace6/General/.dbeaver/data-sources.json',
    beekeeper: '.config/beekeeper-studio/app.db',
    sequelAce: null,
  },
  win32: {
    tableplus: 'AppData/Roaming/com.tinyapp.TablePlus/Data/Connections.json',
    dbeaver: 'AppData/Roaming/DBeaverData/workspace6/General/.dbeaver/data-sources.json',
    beekeeper: 'AppData/Roaming/beekeeper-studio/app.db',
    sequelAce: null,
  },
};

/** Sources whose default location macOS asks about first (TCC): detection never reads them there. */
const ASKS_FIRST: Record<'darwin' | 'linux' | 'win32', ExternalSource[]> = {
  darwin: ['sequelAce'],
  linux: [],
  win32: [],
};

/**
 * Every file detection reads, per OS, in a home holding every source: each source's own file, then the ones beside it
 * that hold more (TablePlus's groups, Beekeeper's write-ahead log). DBeaver's credentials-config.json is read only
 * when the user opts in to importing passwords, which detection never does.
 */
const DETECTION_READS: Record<'darwin' | 'linux' | 'win32', string[]> = {
  darwin: [
    'Library/Application Support/com.tinyapp.TablePlus/Data/Connections.plist',
    'Library/Application Support/com.tinyapp.TablePlus/Data/ConnectionGroups.plist',
    'Library/DBeaverData/workspace6/General/.dbeaver/data-sources.json',
    'Library/Application Support/beekeeper-studio/app.db',
    'Library/Application Support/beekeeper-studio/app.db-wal',
  ],
  linux: [
    '.local/share/DBeaverData/workspace6/General/.dbeaver/data-sources.json',
    '.config/beekeeper-studio/app.db',
    '.config/beekeeper-studio/app.db-wal',
  ],
  win32: [
    'AppData/Roaming/com.tinyapp.TablePlus/Data/Connections.json',
    'AppData/Roaming/com.tinyapp.TablePlus/Data/ConnectionGroups.json',
    'AppData/Roaming/DBeaverData/workspace6/General/.dbeaver/data-sources.json',
    'AppData/Roaming/beekeeper-studio/app.db',
    'AppData/Roaming/beekeeper-studio/app.db-wal',
  ],
};

const COUNTS: Record<ExternalSource, number> = { tableplus: 5, dbeaver: 5, beekeeper: 6, sequelAce: 5 };

const posix = process.platform !== 'win32';

/** The files detection read in `home`, relative to it, sorted (sources are read concurrently). */
async function detectionReads(env: ImportEnvironment): Promise<string[]> {
  touched.splice(0);
  await detectSources(env);
  return touched.map((file) => path.relative(env.home, file).split(path.sep).join('/')).sort();
}

/** Settles with `promise`, or fails once `ms` have passed: what a hung threadpool would do to it. */
const within = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms)),
  ]);

/** A source whose file never answers: a FIFO opened blocking, as macOS holds an open while it waits for consent. */
const stuckSource = (source: ExternalSource, file: string): Importer => ({
  ...IMPORTERS[source],
  defaultPath: () => file,
  read: async (target) => {
    await readInWorker({ file: target, flags: constants.O_RDONLY, maxBytes: 1024, copyTo: null }, 300);
    throw new Error('A blocked FIFO answered');
  },
});

/** A home directory holding every source that runs on `platform`, at its default location. */
function homeWithEverything(platform: keyof typeof LOCATIONS): ImportEnvironment {
  const home = tempDir();
  const where = LOCATIONS[platform];
  for (const [source, relative] of Object.entries(where) as [ExternalSource, string | null][]) {
    if (relative === null) continue;
    const target = path.join(home, relative);
    if (source === 'beekeeper') beekeeperDb(target);
    else if (source === 'tableplus' && target.endsWith('.json')) {
      place(TABLEPLUS, target);
      writeFileSync(target, JSON.stringify(Array(5).fill({ Driver: 'MySQL' })));
    } else place({ tableplus: TABLEPLUS, dbeaver: DBEAVER, sequelAce: SEQUEL_ACE }[source], target);
  }
  return { home, platform };
}

describe('detection', () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    it(`finds each source at its default location on ${platform}, using the injected home`, async () => {
      const env = homeWithEverything(platform);
      const sources = await detectSources(env);
      expect(sources.map((s) => s.source)).toEqual(['tableplus', 'dbeaver', 'beekeeper', 'sequelAce']);
      for (const found of sources) {
        const relative = LOCATIONS[platform][found.source];
        if (relative === null)
          expect(found).toEqual({
            source: found.source,
            status: 'notFound',
            found: false,
            path: null,
            count: null,
          });
        else if (ASKS_FIRST[platform].includes(found.source))
          expect(found).toEqual({
            source: found.source,
            status: 'chooseFile',
            found: false,
            path: path.join(env.home, relative),
            count: null,
          });
        else
          expect(found).toEqual({
            source: found.source,
            status: 'found',
            found: true,
            path: path.join(env.home, relative),
            count: COUNTS[found.source],
          });
      }
    });
  }

  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    it(`reads only each source's own files on ${platform}, never one where macOS asks first`, async () => {
      const env = homeWithEverything(platform);
      expect(await detectionReads(env)).toEqual([...DETECTION_READS[platform]].sort());
      for (const file of DETECTION_READS[platform])
        expect(macosAsksFirst(env, path.join(env.home, file))).toBe(false);
      for (const source of ASKS_FIRST[platform]) {
        const file = IMPORTERS[source].defaultPath(env);
        expect(file !== null && macosAsksFirst(env, file)).toBe(true);
      }
    });
  }

  it('reads just one file per source in an empty home', async () => {
    expect(await detectionReads({ home: tempDir(), platform: 'darwin' })).toEqual([
      'Library/Application Support/beekeeper-studio/app.db',
      'Library/Application Support/com.tinyapp.TablePlus/Data/Connections.plist',
      'Library/DBeaverData/workspace6/General/.dbeaver/data-sources.json',
    ]);
  });

  it('knows the folders macOS asks about before another app reads them', () => {
    const env: ImportEnvironment = { home: '/Users/ada', platform: 'darwin' };
    for (const folder of [
      'Library/Containers/com.example.app/Data/x.plist',
      'Library/Group Containers/group.com.example/x.plist',
      'Library/Mobile Documents/com~apple~CloudDocs/x.json',
      'Desktop/x.json',
      'Documents/x.json',
      'Downloads/x.json',
    ])
      expect(macosAsksFirst(env, path.join(env.home, folder))).toBe(true);
    for (const folder of [
      'Library/Application Support/x/y.plist',
      'Library/DBeaverData/x.json',
      'Documentsx/y',
    ])
      expect(macosAsksFirst(env, path.join(env.home, folder))).toBe(false);
    expect(macosAsksFirst({ ...env, platform: 'linux' }, path.join(env.home, 'Documents/x.json'))).toBe(
      false,
    );
  });

  it.skipIf(!posix)('reports a FIFO where a source keeps its file as not found, at once', async () => {
    const home = tempDir();
    const fifo = path.join(home, LOCATIONS.linux.dbeaver ?? '');
    mkdirSync(path.dirname(fifo), { recursive: true });
    execFileSync('mkfifo', [fifo]);
    const started = Date.now();
    const dbeaver = (await detectSources({ home, platform: 'linux' })).find((s) => s.source === 'dbeaver');
    expect(dbeaver).toEqual({ source: 'dbeaver', status: 'notFound', found: false, path: null, count: null });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it.skipIf(!posix)(
    'reports sources that never answer as unavailable by the deadline, with the reason, while the core keeps reading files',
    async () => {
      // More stuck reads than libuv's threadpool has threads (4): on it, they would stall every fs call.
      const dir = tempDir();
      const fifos = Array.from({ length: 5 }, (_, i) => path.join(dir, `pipe-${i}`));
      for (const fifo of fifos) execFileSync('mkfifo', [fifo]);
      const sources: ExternalSource[] = ['tableplus', 'dbeaver', 'beekeeper', 'sequelAce', 'tableplus'];
      try {
        const started = Date.now();
        const found = await detectSources(
          { home: dir, platform: 'linux' },
          fifos.map((fifo, i) => stuckSource(sources[i] ?? 'tableplus', fifo)),
        );
        expect(Date.now() - started).toBeLessThan(2000);
        expect(found).toEqual(
          fifos.map((fifo, i) => ({
            source: sources[i],
            status: 'unavailable',
            found: true,
            path: fifo,
            count: null,
            reason: `${path.basename(fifo)} didn't answer within 5 seconds`,
          })),
        );

        // The reads are still stuck in open(2); a SQL file and a SQLite database still open.
        const sql = path.join(dir, 'orders.sql');
        writeFileSync(sql, 'select 1;\n');
        const grants = createSqlFileGrants({ store: createMemoryStore() });
        await within(grants.grant([sql]), 2000);
        const paths = {
          dataDir: path.join(dir, 'data'),
          tempDir: path.join(dir, 'temp'),
          logsDir: path.join(dir, 'logs'),
        };
        const read = await within(readSqlFile(sql, { paths, hashes: createHashCache(), grants }), 2000);
        expect(read.text).toBe('select 1;\n');
        const session = await within(
          sqliteDescriptor.connect(
            {
              host: null,
              port: null,
              socketPath: null,
              user: null,
              password: null,
              database: null,
              file: path.join(dir, 'open.sqlite'),
              ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
              options: { create: 'true' },
              readOnly: false,
              applicationName: 'suite-test',
              connectTimeoutMs: 10_000,
              statementTimeoutMs: null,
            },
            new AbortController().signal,
          ),
          2000,
        );
        await session.close();
      } finally {
        // Opening a FIFO's write end ends the open blocked on its read end.
        for (const fifo of fifos) closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK));
      }
    },
  );

  it('finds nothing in an empty home but where macOS asks first', async () => {
    const sources = await detectSources({ home: tempDir(), platform: 'darwin' });
    expect(sources.map((s) => s.status)).toEqual(['notFound', 'notFound', 'notFound', 'chooseFile']);
    expect(sources.every((s) => !s.found && s.count === null)).toBe(true);
  });

  it('reports a source whose file is unreadable as unavailable, with a reason that holds none of the file', async () => {
    const home = tempDir();
    place(fixture('dbeaver', 'malformed.txt'), path.join(home, LOCATIONS.linux.dbeaver ?? ''));
    const dbeaver = (await detectSources({ home, platform: 'linux' })).find((s) => s.source === 'dbeaver');
    expect(dbeaver).toMatchObject({ status: 'unavailable', found: true, count: null });
    expect(dbeaver?.reason).toBe('data-sources.json could not be read');
  });

  it('reads a source from its default location when no path is given, and NOT_FOUND when there is none', async () => {
    const env = homeWithEverything('darwin');
    expect((await readSource(env, 'tableplus', undefined, false)).candidates).toHaveLength(5);
    await expect(
      readSource({ home: tempDir(), platform: 'darwin' }, 'dbeaver', undefined, false),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('reads a source where macOS asks first only from a chosen file', async () => {
    const env = homeWithEverything('darwin');
    touched.splice(0);
    await expect(readSource(env, 'sequelAce', undefined, false)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(touched).toEqual([]);
    expect((await readSource(env, 'sequelAce', SEQUEL_ACE, false)).candidates).toHaveLength(5);
  });

  it('reads a source from a chosen file', async () => {
    const result = await readSource({ home: tempDir(), platform: 'linux' }, 'dbeaver', DBEAVER, false);
    expect(result.candidates).toHaveLength(5);
  });

  it('takes the home directory and platform from the environment, falling back to the real ones', () => {
    expect(importEnvironment({ SUITE_IMPORT_HOME: '/fake/home', SUITE_IMPORT_PLATFORM: 'win32' })).toEqual({
      home: '/fake/home',
      platform: 'win32',
    });
    expect(importEnvironment({}).platform).toBe(process.platform);
    expect(importEnvironment({}).home).not.toBe('');
  });
});

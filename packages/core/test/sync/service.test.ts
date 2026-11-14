import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { suiteError, type SyncScope, type SyncSecretsMode } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSavedPathGrants, UNHELD_GRANT_MS, type SavedPathGrants } from '#core/files/saved-grants';
import { silentLogger } from '#core/server/logger';
import { createSqliteStore } from '#core/store/sqlite';
import type { AppStore } from '#core/store/types';
import type { RunReport } from '#core/sync/engine';
import { deriveKey, open, opensVerifier, seal, secretAad, type SyncKey } from '#core/sync/crypto';
import { portableConnection } from '#core/sync/entities/connections';
import { writeEntity } from '#core/sync/folder';
import { encodeFile, type SyncEnvelope, type SyncManifest } from '#core/sync/format';
import { endpointOf } from '#core/sync/guards';
import { fileOptionsOf } from '#core/sync';
import { createSyncService, kindsOf, SYNC_TIMING, type SyncService } from '#core/sync/service';
import type { SyncWatcher } from '#core/sync/watch';
import { GIT } from './git-support';
import { connection, id, MANIFEST, tempDir } from './harness';

// WP 5.20 PR 6 (plan §3.2, §3.3, §3.6): the sync service behind sync.*. Configure needs main's `sync` grant and an
// empty folder or one with a manifest; off, nothing is watched or touched; runs follow local changes after 5 s and
// folder events after 2 s, one at a time with one queued; errors back off; disable clears everything but the files.
// The passphrase: a wrong one writes nothing, and a replaced manifest drops the key.

const PASSPHRASE = 'a long enough passphrase';
// Each passphrase derives a key with scrypt at 128 MiB: slow on a loaded machine, so those cases get more time.
const REPORT: RunReport = {
  imported: 0,
  exported: 0,
  held: 0,
  conflicts: 0,
  skipped: 0,
  unwritten: 0,
  manifestVersion: 1,
};

interface Harness {
  store: AppStore;
  service: SyncService;
  grants: ReturnType<typeof createSavedPathGrants>;
  events: { event: string; payload: unknown }[];
  watchers: { root: string; onChange: () => void; closed: boolean }[];
  runs: number;
  /** What the fake main stored: the passphrase only ever sealed. */
  sealed: string[];
  /** Makes the next runs fail (true) or succeed. */
  failing: boolean;
  /** While set, a run waits for it. */
  gate: Promise<void> | null;
  /** What the next runs report. */
  report: RunReport;
}

let current: Harness | null = null;
const stores: AppStore[] = [];
afterEach(() => {
  current?.service.close();
  current = null;
  for (const store of stores.splice(0)) store.close();
  vi.useRealTimers();
});

function harness(
  options: {
    realRuns?: boolean;
    weak?: boolean;
    store?: AppStore;
    now?: () => Date;
    findGit?: () => string | null;
    /** Runs throw these, one each, before they succeed. */
    failWith?: Error[];
    /** The service's grant checks answer from memory after the first (see `rememberedGrants`). */
    rememberGrants?: boolean;
  } = {},
): Harness {
  const dataDir = tempDir();
  const store = options.store ?? createSqliteStore(path.join(dataDir, 'suite.db'));
  if (!options.store) stores.push(store);
  const paths = { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') };
  const grants = createSavedPathGrants({ store, paths, logger: silentLogger });
  const h: Harness = {
    store,
    grants,
    events: [],
    watchers: [],
    runs: 0,
    sealed: [],
    failing: false,
    gate: null,
    report: REPORT,
    service: null as unknown as SyncService,
  };
  h.service = createSyncService({
    store,
    events: { broadcast: (event, payload) => void h.events.push({ event, payload }) },
    logger: silentLogger,
    grants: options.rememberGrants ? rememberedGrants(grants) : grants,
    secrets: {
      status: () => Promise.resolve({ available: true, backend: 'test', weak: options.weak ?? false }),
      encrypt: (plaintext) => {
        const ciphertext = `sealed:${Buffer.from(plaintext).toString('base64')}`;
        h.sealed.push(ciphertext);
        return Promise.resolve({ ciphertext, backend: 'test' });
      },
      decrypt: (ciphertext) =>
        Promise.resolve(Buffer.from(ciphertext.slice('sealed:'.length), 'base64').toString()),
    },
    fileOptions: () => new Set(),
    validateConnection: () => undefined,
    hostname: () => 'test computer',
    dataDir,
    egress: null,
    ...(options.findGit ? { findGit: options.findGit } : {}),
    ...(options.now ? { now: options.now } : {}),
    watch: (root, onChange) => {
      const entry = { root, onChange, closed: false };
      h.watchers.push(entry);
      return {
        close: () => {
          entry.closed = true;
        },
      } satisfies SyncWatcher;
    },
    ...(options.realRuns
      ? {}
      : {
          run: async () => {
            h.runs++;
            if (h.gate) await h.gate;
            if (h.failing) throw new Error('the folder went away');
            const next = options.failWith?.shift();
            if (next) throw next;
            return h.report;
          },
        }),
  });
  current = h;
  return h;
}

/**
 * `grants`, with each path's `require` answered by its first answer, which configure gets. A run a fake timer starts
 * then reaches `run` without real I/O (require's realpath goes to libuv's pool, which lags on a loaded machine), so
 * advancing the timers settles it.
 */
function rememberedGrants(grants: SavedPathGrants): SavedPathGrants {
  const answers = new Map<string, Promise<string>>();
  return {
    ...grants,
    require(kind, input, hint) {
      const key = `${kind}:${input}`;
      const answer = answers.get(key) ?? grants.require(kind, input, hint);
      answers.set(key, answer);
      return answer;
    },
  };
}

/** A folder chosen in main's dialog with grant `sync`. */
async function chosen(h: Harness, files: Record<string, string> = {}): Promise<string> {
  const dir = tempDir('suite-sync-target-');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  await h.grants.grant('sync', [dir]);
  return dir;
}

const configure = (
  h: Harness,
  dir: string,
  scopes: SyncScope[] = ['connections', 'settings'],
  secrets: SyncSecretsMode = 'exclude',
) => h.service.configure({ target: { kind: 'folder', path: dir }, scopes, secrets });

/**
 * Moves the fake clock by `ms`, then lets the runs it started finish. With `rememberGrants` they do no real I/O, so one
 * real turn of the event loop (setImmediate isn't faked) drains them.
 */
async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await new Promise((resolve) => setImmediate(resolve));
}

const folderBytes = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (at: string): void => {
    for (const name of readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, name.name);
      if (name.isDirectory()) walk(full);
      else out[path.relative(dir, full)] = readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
};

describe('configure', () => {
  it('refuses a folder without the sync grant', async () => {
    const h = harness();
    const dir = tempDir('suite-sync-target-');
    await expect(configure(h, dir)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
    expect(h.store.sync.config.get()).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses a non-empty folder without a manifest', async () => {
    const h = harness();
    const dir = await chosen(h, { 'notes.txt': 'mine' });
    await expect(configure(h, dir)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notEmpty' },
    });
    expect(readdirSync(dir)).toEqual(['notes.txt']);
  });

  it('starts an empty folder with a manifest', async () => {
    const h = harness();
    const dir = await chosen(h, { '.DS_Store': '' });
    const status = await configure(h, dir);
    expect(status).toMatchObject({
      state: 'idle',
      target: { kind: 'folder', path: dir },
      scopes: ['connections', 'settings'],
      secrets: 'exclude',
      machine: { label: 'test computer' },
    });
    expect(JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'))).toMatchObject({
      format: 'suite-sync',
      version: 1,
      encryption: null,
    });
    expect(h.events.map((e) => e.event)).toContain('sync.changed');
  });

  it('joins a folder with a manifest, leaving it as it is', async () => {
    const h = harness();
    const manifest = encodeFile(MANIFEST).toString();
    const dir = await chosen(h, { 'manifest.json': manifest, 'connections/x.json': '{}' });
    await configure(h, dir);
    expect(readFileSync(path.join(dir, 'manifest.json'), 'utf8')).toBe(manifest);
  });

  it('refuses a folder written by a newer version', async () => {
    const h = harness();
    const dir = await chosen(h, { 'manifest.json': encodeFile({ ...MANIFEST, version: 2 }).toString() });
    await expect(configure(h, dir)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'formatTooNew' },
    });
  });

  it('asks for the passphrase when secrets are encrypted', async () => {
    const h = harness();
    const dir = await chosen(h);
    expect(await configure(h, dir, ['connections'], 'encrypt')).toMatchObject({
      state: 'needsPassphrase',
      hasPassphrase: false,
    });
  });
});

describe('scheduling', () => {
  beforeEach(() =>
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }),
  );

  it('off starts no watcher and touches no file', async () => {
    const h = harness({ rememberGrants: true });
    await h.service.start();
    h.store.connections.save(connection(id(1)));
    await advance(10 * 60_000);
    expect(h.watchers).toEqual([]);
    expect(h.runs).toBe(0);
    expect(h.service.status()).toMatchObject({ state: 'off', target: null, machine: null });
  });

  it('a local change exports after 5 s', async () => {
    const h = harness({ rememberGrants: true });
    await configure(h, await chosen(h));
    await advance(0);
    const first = h.runs;
    h.store.connections.save(connection(id(1)));
    await advance(SYNC_TIMING.localMs - 1);
    h.store.connections.save(connection(id(2)));
    await advance(SYNC_TIMING.localMs - 1);
    expect(h.runs).toBe(first);
    await advance(1);
    expect(h.runs).toBe(first + 1);
  });

  it('a folder event imports after 2 s', async () => {
    const h = harness({ rememberGrants: true });
    await configure(h, await chosen(h));
    await advance(0);
    const first = h.runs;
    expect(h.watchers.filter((w) => !w.closed)).toHaveLength(1);
    h.watchers[0]!.onChange();
    await advance(SYNC_TIMING.folderMs - 1);
    expect(h.runs).toBe(first);
    await advance(1);
    expect(h.runs).toBe(first + 1);
  });

  it('polls a folder that sends no events', async () => {
    const h = harness({ rememberGrants: true });
    await configure(h, await chosen(h));
    await advance(0);
    const first = h.runs;
    await advance(SYNC_TIMING.pollMs);
    expect(h.runs).toBe(first + 1);
  });

  it('a request during a run queues one more', async () => {
    const h = harness({ rememberGrants: true });
    let release: () => void = () => undefined;
    h.gate = new Promise((resolve) => (release = resolve));
    await configure(h, await chosen(h));
    await advance(0);
    expect(h.runs).toBe(1);
    expect(h.service.status().state).toBe('syncing');
    for (let i = 0; i < 3; i++) {
      h.watchers[0]!.onChange();
      await advance(SYNC_TIMING.folderMs);
    }
    expect(h.runs).toBe(1);
    h.gate = null;
    release();
    await advance(0);
    expect(h.runs).toBe(2);
    await advance(0);
    expect(h.runs).toBe(2);
    expect(h.service.status().state).toBe('idle');
  });

  it('errors back off 1, 2, 5, 15 minutes; sync.now always runs', async () => {
    const h = harness({ rememberGrants: true });
    h.failing = true;
    await configure(h, await chosen(h));
    await advance(0);
    expect(h.runs).toBe(1);
    expect(h.service.status()).toMatchObject({ state: 'error', error: { code: 'INTERNAL' } });
    for (const minutes of [1, 2, 5, 15, 15]) {
      const before = h.runs;
      // A local change doesn't hurry an automatic retry.
      h.store.connections.save(connection(id(before)));
      await advance(minutes * 60_000 - 1);
      expect(h.runs, `${minutes} min`).toBe(before);
      await advance(1);
      expect(h.runs, `${minutes} min`).toBe(before + 1);
    }
    const before = h.runs;
    h.failing = false;
    await expect(h.service.now()).resolves.toMatchObject({ state: 'idle', error: null });
    expect(h.runs).toBe(before + 1);
  });

  it('sync.now is refused while off', async () => {
    const h = harness({ rememberGrants: true });
    await expect(h.service.now()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
});

describe('disable', () => {
  it('clears every table, revokes the grant and leaves the files', async () => {
    const h = harness({ realRuns: true });
    const dir = await chosen(h);
    h.store.connections.save(connection(id(1)));
    await configure(h, dir);
    await h.service.now();
    const files = folderBytes(dir);
    expect(Object.keys(files)).toContain(`connections/${id(1)}.json`);
    expect(h.store.sync.entities.all()).not.toEqual([]);
    expect(await h.service.disable()).toMatchObject({ state: 'off', target: null });
    expect(h.store.sync.config.get()).toBeNull();
    expect(h.store.sync.entities.all()).toEqual([]);
    expect(h.store.sync.items.list()).toEqual([]);
    expect(h.watchers.every((w) => w.closed)).toBe(true);
    expect(folderBytes(dir)).toEqual(files);
    expect(h.store.savedPathGrants.all().filter((g) => g.kind === 'sync')).toEqual([]);
    await expect(configure(h, dir)).rejects.toMatchObject({ data: { reason: 'notChosen' } });
  });
});

describe('the grant', () => {
  it('survives the sweep while sync is configured', async () => {
    let now = new Date('2026-11-03T10:00:00.000Z');
    const dataDir = tempDir();
    const store = createSqliteStore(path.join(dataDir, 'suite.db'));
    stores.push(store);
    const h = harness({ store, now: () => now });
    const dir = await chosen(h);
    await configure(h, dir);
    now = new Date(now.getTime() + UNHELD_GRANT_MS * 3);
    const later = createSavedPathGrants({
      store,
      paths: { dataDir, tempDir: dataDir, logsDir: dataDir },
      now: () => now,
    });
    expect(later.sweep()).toBe(0);
    await expect(later.require('sync', dir)).resolves.toBeTruthy();
  });
});

describe('scopes and file options', () => {
  it('maps scopes to the kinds a run covers', () => {
    expect([...kindsOf(['connections', 'savedQueries'])].sort()).toEqual([
      'connection',
      'group',
      'savedQuery',
      'savedQueryFolder',
    ]);
    expect([...kindsOf(['snippets', 'settings'])].sort()).toEqual(['setting', 'snippet']);
  });

  it("strips the options. prefix from a driver's file fields", () => {
    const fileOptions = fileOptionsOf({
      list: () => [],
      get: () =>
        ({
          info: {
            fields: [
              { key: 'options.sslrootcert', kind: 'file' },
              { key: 'options.application_name', kind: 'text' },
              { key: 'file', kind: 'file' },
            ],
          },
        }) as never,
    });
    expect([...fileOptions('postgres')]).toEqual(['sslrootcert']);
  });
});

describe('the passphrase', { timeout: 30_000 }, () => {
  it('creates the verifier in a folder without one, and seals the passphrase with main', async () => {
    const h = harness();
    const dir = await chosen(h);
    await configure(h, dir, ['connections'], 'encrypt');
    const status = await h.service.setPassphrase(PASSPHRASE);
    expect(status).toMatchObject({ state: 'idle', hasPassphrase: true, passphraseSaved: true });
    const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as {
      encryption: { kdf: string; verifier: string } | null;
    };
    expect(manifest.encryption).toMatchObject({ kdf: 'scrypt' });
    expect(h.store.sync.config.get()?.passphraseCiphertext).toBe(h.sealed[0]);
    expect(JSON.stringify(status)).not.toContain(PASSPHRASE);
    expect(JSON.stringify(h.events)).not.toContain(PASSPHRASE);
  });

  it('a wrong passphrase writes nothing and stores nothing', async () => {
    const h = harness();
    const dir = await chosen(h);
    await configure(h, dir, ['connections'], 'encrypt');
    await h.service.setPassphrase(PASSPHRASE);
    await h.service.setPassphrase(null);
    const before = { files: folderBytes(dir), status: h.service.status(), sealed: h.sealed.length };
    await expect(h.service.setPassphrase('not the folder passphrase')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'wrongPassphrase' },
    });
    expect(folderBytes(dir)).toEqual(before.files);
    expect(h.service.status()).toEqual(before.status);
    expect(h.sealed).toHaveLength(before.sealed);
    expect(h.store.sync.config.get()?.passphraseCiphertext).toBeNull();
  });

  it('on a weak keyring the passphrase is held for the session only', async () => {
    const h = harness({ weak: true });
    await configure(h, await chosen(h), ['connections'], 'encrypt');
    expect(await h.service.setPassphrase(PASSPHRASE)).toMatchObject({
      hasPassphrase: true,
      passphraseSaved: false,
    });
    expect(h.sealed).toEqual([]);
    expect(h.store.sync.config.get()?.passphraseCiphertext).toBeNull();
  });

  it('a saved passphrase opens the folder again at the next start', async () => {
    const dataDir = tempDir();
    const store = createSqliteStore(path.join(dataDir, 'suite.db'));
    stores.push(store);
    const first = harness({ store });
    await configure(first, await chosen(first), ['connections'], 'encrypt');
    await first.service.setPassphrase(PASSPHRASE);
    first.service.close();
    const second = harness({ store });
    await second.service.start();
    expect(second.service.status()).toMatchObject({ state: 'idle', hasPassphrase: true });
  });

  it('a replaced manifest drops the key and asks again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const h = harness({ realRuns: true });
    const dir = await chosen(h);
    await configure(h, dir, ['connections'], 'encrypt');
    await h.service.setPassphrase(PASSPHRASE);
    // Someone writes a manifest of their own, with their passphrase's verifier.
    const other = harness();
    const otherDir = await chosen(other);
    await configure(other, otherDir, ['connections'], 'encrypt');
    await other.service.setPassphrase('someone else’s passphrase');
    writeFileSync(path.join(dir, 'manifest.json'), readFileSync(path.join(otherDir, 'manifest.json')));
    current = h;
    expect(await h.service.now()).toMatchObject({ state: 'needsPassphrase', hasPassphrase: false });
    other.service.close();
  });

  it('a manifest older than the version pinned stops sync', async () => {
    const h = harness({ realRuns: true });
    const dir = await chosen(h);
    await configure(h, dir);
    await h.service.now();
    const pinned = JSON.parse(h.store.sync.config.get()?.manifestPin ?? 'null') as { version: number };
    expect(pinned.version).toBe(1);
    writeFileSync(path.join(dir, 'manifest.json'), encodeFile({ ...MANIFEST, version: 0 }));
    expect(await h.service.now()).toMatchObject({
      state: 'error',
      error: { code: 'IO_ERROR', data: { reason: 'manifestInvalid' } },
    });
  });

  it('forgets a target’s passphrase when the target changes', async () => {
    const h = harness();
    await configure(h, await chosen(h), ['connections'], 'encrypt');
    await h.service.setPassphrase(PASSPHRASE);
    const status = await configure(h, await chosen(h), ['connections'], 'encrypt');
    expect(status).toMatchObject({ state: 'needsPassphrase', hasPassphrase: false, passphraseSaved: false });
    expect(existsSync(path.join(status.target!.path, 'manifest.json'))).toBe(true);
  });
});

describe('replacing the passphrase', { timeout: 30_000 }, () => {
  const NEW = 'a brand new passphrase';
  const manifestOf = (dir: string) =>
    JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as SyncManifest;
  const keyOf = (dir: string, passphrase: string): Promise<SyncKey> =>
    deriveKey(passphrase, manifestOf(dir).encryption!.salt);
  const portable = portableConnection(
    { ...connection(id(1)), storedSecrets: [] },
    { fileOptions: () => new Set() },
  );
  const aad = secretAad(id(1), 'dbPassword', endpointOf(portable));
  const envelopeFile = (dir: string): SyncEnvelope =>
    JSON.parse(readFileSync(path.join(dir, 'connections', `${id(1)}.json`), 'utf8')) as SyncEnvelope;

  /** A folder on the old passphrase, holding a password only another computer stores. */
  async function folderWithOthersSecret(h: Harness): Promise<string> {
    const dir = await chosen(h);
    await configure(h, dir, ['connections'], 'encrypt');
    await h.service.setPassphrase(PASSPHRASE);
    const old = await keyOf(dir, PASSPHRASE);
    await writeEntity(
      { path: dir, realPath: dir },
      {
        version: 1,
        kind: 'connection',
        id: id(1),
        modifiedAt: '2026-11-03T10:00:00.000Z',
        by: { machine: 'machine-c', label: 'c' },
        data: portable,
        secrets: { dbPassword: seal(old, 'only on c', aad) },
      },
    );
    return dir;
  }

  it('needs the current passphrase here', async () => {
    const h = harness();
    await configure(h, await chosen(h), ['connections'], 'encrypt');
    await expect(h.service.setPassphrase(NEW, true)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'passphraseUnknown' },
    });
  });

  it('re-seals every value in the folder, including a secret only another computer stores', async () => {
    const h = harness();
    const dir = await folderWithOthersSecret(h);
    const old = await keyOf(dir, PASSPHRASE);
    expect(await h.service.setPassphrase(NEW, true)).toMatchObject({
      hasPassphrase: true,
      passphraseSaved: true,
    });
    const next = await keyOf(dir, NEW);
    expect(opensVerifier(next, manifestOf(dir).encryption!)).toBe(true);
    const sealed = envelopeFile(dir).secrets!['dbPassword']!;
    expect(open(next, sealed, aad)).toBe('only on c');
    expect(open(old, sealed, aad)).toBeNull();
    expect(h.store.sync.config.get()).toMatchObject({
      passphraseCiphertext: h.sealed.at(-1),
      replacePending: null,
    });
  });

  it('interrupted after the entity files, resumes at the next start; the manifest is written last', async () => {
    const dataDir = tempDir();
    const store = createSqliteStore(path.join(dataDir, 'suite.db'));
    stores.push(store);
    const h = harness({ store });
    const dir = await folderWithOthersSecret(h);
    const before = readFileSync(path.join(dir, 'manifest.json'), 'utf8');
    // The root can't take the manifest's temp file; the connections folder still takes the entity's.
    chmodSync(dir, 0o555);
    try {
      await expect(h.service.setPassphrase(NEW, true)).rejects.toBeTruthy();
    } finally {
      chmodSync(dir, 0o755);
    }
    expect(readFileSync(path.join(dir, 'manifest.json'), 'utf8')).toBe(before);
    expect(store.sync.config.get()?.replacePending).not.toBeNull();
    h.service.close();
    const again = harness({ store });
    await again.service.start();
    expect(again.service.status()).toMatchObject({ state: 'idle', hasPassphrase: true });
    const next = await keyOf(dir, NEW);
    expect(opensVerifier(next, manifestOf(dir).encryption!)).toBe(true);
    expect(open(next, envelopeFile(dir).secrets!['dbPassword']!, aad)).toBe('only on c');
    expect(store.sync.config.get()?.replacePending).toBeNull();
  });
});

describe('review of #523', { timeout: 30_000 }, () => {
  const NEW = 'a brand new passphrase';

  /** A run held until the returned function lets it end. */
  function holdRuns(h: Harness): () => void {
    let release: () => void = () => undefined;
    h.gate = new Promise((resolve) => (release = resolve));
    return () => {
      h.gate = null;
      release();
    };
  }
  /** Whether `promise` settled within a few real ticks. */
  async function settledSoon(promise: Promise<unknown>): Promise<boolean> {
    let done = false;
    void promise.then(
      () => (done = true),
      () => (done = true),
    );
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    return done;
  }

  it('a passphrase change, a first passphrase and resolve wait for the run under way, and no run starts meanwhile', async () => {
    const h = harness();
    const dir = await chosen(h);
    // Secrets excluded, so runs go on before any passphrase is set.
    await configure(h, dir);
    for (const step of [
      () => h.service.setPassphrase(PASSPHRASE),
      () => h.service.setPassphrase(NEW, true),
      () => h.service.resolve([], 'local'),
    ]) {
      await h.service.now().catch(() => undefined);
      const release = holdRuns(h);
      const held = h.service.now();
      await settledSoon(Promise.resolve());
      const runs = h.runs;
      const change = step();
      expect(await settledSoon(change)).toBe(false);
      release();
      await held;
      await change;
      // The run under way ended before the change; none started during it.
      expect(h.runs).toBe(runs);
    }
    expect(await keyOpens(dir, NEW)).toBe(true);
  });

  it('a new target waits for the old run, and its grant goes once the new one is saved', async () => {
    const h = harness();
    const first = await chosen(h);
    await configure(h, first);
    await h.service.now();
    const release = holdRuns(h);
    const held = h.service.now();
    await settledSoon(Promise.resolve());
    const second = await chosen(h);
    const retarget = configure(h, second);
    expect(await settledSoon(retarget)).toBe(false);
    release();
    await held;
    expect(await retarget).toMatchObject({ target: { path: second } });
    const grants = h.store.savedPathGrants.all().filter((g) => g.kind === 'sync');
    expect(grants.map((g) => g.path)).toEqual([second]);
  });

  it('watches the folder by its realpath', async () => {
    const h = harness();
    const dir = await chosen(h);
    const link = path.join(tempDir(), 'link');
    symlinkSync(dir, link);
    await h.grants.grant('sync', [link]);
    await configure(h, link);
    expect(h.watchers.filter((w) => !w.closed).map((w) => w.root)).toEqual([dir]);
  });

  it('a run whose every export failed is an error, not a healthy run', async () => {
    const h = harness();
    await configure(h, await chosen(h));
    h.report = { ...REPORT, exported: 0, unwritten: 2 };
    expect(await h.service.now()).toMatchObject({ state: 'error', error: { code: 'IO_ERROR' } });
    h.report = { ...REPORT, exported: 1, unwritten: 1 };
    expect(await h.service.now()).toMatchObject({ state: 'idle', error: null, skipped: 0 });
  });

  it('a replace interrupted on a weak keyring asks for the passphrases to finish it, and syncs nothing meanwhile', async () => {
    const dataDir = tempDir();
    const store = createSqliteStore(path.join(dataDir, 'suite.db'));
    stores.push(store);
    const h = harness({ store, weak: true });
    const dir = await chosen(h);
    await configure(h, dir, ['connections'], 'encrypt');
    await h.service.setPassphrase(PASSPHRASE);
    chmodSync(dir, 0o555);
    try {
      await expect(h.service.setPassphrase(NEW, true)).rejects.toBeTruthy();
    } finally {
      chmodSync(dir, 0o755);
    }
    h.service.close();
    const again = harness({ store, weak: true });
    await again.service.start();
    expect(again.service.status()).toMatchObject({
      state: 'needsPassphrase',
      error: { data: { reason: 'passphraseUnknown' } },
    });
    // The new passphrase alone can't finish: the values still sealed with the old one need it.
    await expect(again.service.setPassphrase(NEW)).rejects.toMatchObject({
      data: { reason: 'passphraseUnknown' },
    });
    expect(await again.service.setPassphrase(PASSPHRASE)).toMatchObject({ state: 'needsPassphrase' });
    const runs = again.runs;
    await again.service.now();
    expect(again.runs).toBe(runs);
    expect(await again.service.setPassphrase(NEW)).toMatchObject({
      state: 'idle',
      hasPassphrase: true,
      error: null,
    });
    expect(await keyOpens(dir, NEW)).toBe(true);
    expect(store.sync.config.get()?.replacePending).toBeNull();
  });
});

/** Whether `passphrase` opens the folder's verifier now. */
async function keyOpens(dir: string, passphrase: string): Promise<boolean> {
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as SyncManifest;
  return opensVerifier(await deriveKey(passphrase, manifest.encryption!.salt), manifest.encryption!);
}

describe('the git target', { timeout: 60_000 }, () => {
  const rejected = () =>
    suiteError('TOOL_FAILED', 'git push failed: rejected', { data: { reason: 'pushRejected' } });

  it('a rejected push runs again, at most 3 times in all', async () => {
    // Only sync.now runs: the run configure schedules waits on a fake clock.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const h = harness({ failWith: [rejected(), rejected()] });
    await configure(h, await chosen(h));
    const before = h.runs;
    expect(await h.service.now()).toMatchObject({ state: 'idle', error: null });
    expect(h.runs - before).toBe(3);
    const again = harness({ failWith: [rejected(), rejected(), rejected(), rejected()] });
    await configure(again, await chosen(again));
    const start = again.runs;
    expect(await again.service.now()).toMatchObject({
      state: 'error',
      error: { code: 'TOOL_FAILED', data: { reason: 'pushRejected' } },
    });
    expect(again.runs - start).toBe(3);
  });

  it('without git, configure says gitNotFound', async () => {
    const h = harness({ findGit: () => null });
    const dir = await chosen(h);
    await expect(
      h.service.configure({
        target: { kind: 'git', path: dir },
        scopes: ['connections'],
        secrets: 'exclude',
      }),
    ).rejects.toMatchObject({ code: 'TOOL_NOT_FOUND', data: { reason: 'gitNotFound', tool: 'git' } });
  });

  it.runIf(GIT !== null && process.platform !== 'win32')(
    'configure takes a repository of its own, writes the manifest and reports the branch',
    async () => {
      const h = harness({ realRuns: true });
      const repo = tempDir('suite-sync-repo-');
      execFileSync(GIT!, ['init', '-q', '-b', 'main', repo]);
      writeFileSync(path.join(repo, 'README.md'), '# sync');
      await h.grants.grant('sync', [repo]);
      const status = await h.service.configure({
        target: { kind: 'git', path: repo },
        scopes: ['connections'],
        secrets: 'exclude',
      });
      expect(status).toMatchObject({
        state: 'idle',
        target: { kind: 'git', path: repo },
        git: { remoteHost: null, branch: 'main', upstream: false },
      });
      expect(existsSync(path.join(repo, 'manifest.json'))).toBe(true);
      h.store.connections.save(connection(id(1)));
      await h.service.now();
      expect(execFileSync(GIT!, ['-C', repo, 'ls-files'], { encoding: 'utf8' })).toContain(
        `connections/${id(1)}.json`,
      );
      // A folder that isn't a repository is refused.
      const plain = await chosen(h);
      await expect(
        h.service.configure({
          target: { kind: 'git', path: plain },
          scopes: ['connections'],
          secrets: 'exclude',
        }),
      ).rejects.toMatchObject({ data: { reason: 'notRepository' } });
    },
  );
});

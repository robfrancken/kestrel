import { createHash, randomUUID } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { hostname as osHostname } from 'node:os';

import {
  isSuiteError,
  suiteError,
  SYNC_SCOPES,
  toSuiteError,
  type ConnectionDraft,
  type SuiteError,
  type SyncEntityKind,
  type SyncItem,
  type SyncScope,
  type SyncSecretsMode,
  type SyncStatus,
  type SyncTarget,
} from '@suite/contracts';

import type { SavedPathGrants } from '../files/saved-grants';
import type { EventBus, Logger } from '../services';
import type { AppStore, SyncConfigRecord } from '../store/types';
import { deriveKey, newEncryption, newSalt, open, opensVerifier, seal, secretAad, type SyncKey } from './crypto';
import { resolveItems, runSync, type EngineDeps, type ItemData, type RunReport } from './engine';
import { PortableConnectionSchema } from './entities/connections';
import { cleanTemp, readManifest, readTarget, writeEntity, writeManifest, type SyncRoot } from './folder';
import { EncryptionSchema, MANIFEST_FILE, SYNC_FORMAT_VERSION, type SyncEncryption } from './format';
import { endpointOf } from './guards';
import { folderTransport, type Transport } from './transport';
import { watchSyncFolder, type SyncWatcher } from './watch';

// The sync service behind sync.* (WP 5.20 plan §3.2–§3.3, §3.6; PR 6). It holds the configuration, the passphrase's
// key for this session, and the schedule:
// - Off by default: with no configuration it watches nothing, reads and writes no sync file and runs nothing.
// - Configure needs main's `sync` grant for the folder (files/saved-grants.ts) and an empty folder, which gets a
//   manifest, or one that has one. Disable clears every sync table and the grant, and leaves the files.
// - Runs: 5 s after a local change, 2 s after the last folder event, every 60 s (a cloud folder may send no events),
//   and at once for sync.now. One at a time: a request during a run queues exactly one more. Automatic runs back off
//   after errors (1, 2, 5, then every 15 minutes); sync.now always tries.
// - The passphrase is checked against the manifest's verifier before anything is written or stored (a wrong one
//   changes nothing), sealed by main's secret store (never on a weak keyring), and pinned: a manifest whose encryption
//   changed drops the key, so secrets are never written under someone else's passphrase. The manifest's version is
//   pinned too, and a lower one stops sync.

export const SYNC_TIMING = {
  localMs: 5000,
  folderMs: 2000,
  pollMs: 60_000,
  backoffMinutes: [1, 2, 5, 15],
} as const;

/** The kinds each scope syncs. */
const SCOPE_KINDS: Readonly<Record<SyncScope, readonly SyncEntityKind[]>> = {
  connections: ['connection', 'group'],
  savedQueries: ['savedQuery', 'savedQueryFolder'],
  snippets: ['snippet'],
  settings: ['setting'],
};

export const kindsOf = (scopes: readonly SyncScope[]): ReadonlySet<SyncEntityKind> =>
  new Set(scopes.flatMap((scope) => SCOPE_KINDS[scope]));

/**
 * The `options` keys each engine's driver declares as files: its fields `options.<key>` of kind `file`, without the
 * prefix, as connections store them (briefs/sync-plan.md, "For PR 6").
 */
export function fileOptionsOf(drivers: {
  get(engine: string): { info: { fields: readonly { key: string; kind: string }[] } };
}): (engine: string) => ReadonlySet<string> {
  return (engine) => {
    try {
      return new Set(
        drivers
          .get(engine)
          .info.fields.flatMap((field) =>
            field.kind === 'file' && field.key.startsWith('options.') ? [field.key.slice('options.'.length)] : [],
          ),
      );
    } catch {
      return new Set();
    }
  };
}

export interface SyncServiceDeps {
  store: AppStore;
  events: Pick<EventBus, 'broadcast'>;
  logger: Pick<Logger, 'warn' | 'info'>;
  grants: Pick<SavedPathGrants, 'require' | 'revoke'>;
  /** Main's secret store, for the passphrase. */
  secrets: {
    status(): Promise<{ available: boolean; backend: string; weak: boolean }>;
    encrypt(plaintext: string): Promise<{ ciphertext: string; backend: string }>;
    decrypt(ciphertext: string): Promise<string>;
  };
  fileOptions: (engine: string) => ReadonlySet<string>;
  validateConnection: (draft: ConnectionDraft) => void;
  onEndpointChanged?: EngineDeps['onEndpointChanged'];
  onDeleted?: EngineDeps['onDeleted'];
  /** PR 5's holds and secrets for one run, given the passphrase's key (null while secrets are excluded). */
  runHooks?: (key: SyncKey | null) => Promise<Partial<EngineDeps>>;
  now?: () => Date;
  hostname?: () => string;
  watch?: (root: string, onChange: () => void) => SyncWatcher;
  /** Test seam: the run itself. */
  run?: (deps: EngineDeps, transport: Transport, signal?: AbortSignal) => Promise<RunReport>;
}

export interface SyncService {
  status(): SyncStatus;
  configure(params: { target: SyncTarget; scopes: SyncScope[]; secrets: SyncSecretsMode }): Promise<SyncStatus>;
  disable(): Promise<SyncStatus>;
  /** Runs now (after a run under way, if any); UNSUPPORTED while off. */
  now(): Promise<SyncStatus>;
  /** `replace` re-seals every value in the folder under the new passphrase (the current one must be known here). */
  setPassphrase(passphrase: string | null, replace?: boolean): Promise<SyncStatus>;
  items(): SyncItem[];
  resolve(itemIds: readonly string[], keep: 'local' | 'remote'): Promise<SyncStatus>;
  /** At core start: opens the saved passphrase and starts watching, when sync is on. */
  start(): Promise<void>;
  close(): void;
}

/** What the manifest pin holds (plan §3.3 "Pinning"): the version last read, and the verifier's hash once it opened. */
interface Pin {
  version: number;
  encryption: string | null;
}

const pinOf = (config: SyncConfigRecord | null): Pin => {
  try {
    const value = JSON.parse(config?.manifestPin ?? 'null') as Partial<Pin> | null;
    return {
      version: typeof value?.version === 'number' ? value.version : 0,
      encryption: typeof value?.encryption === 'string' ? value.encryption : null,
    };
  } catch {
    return { version: 0, encryption: null };
  }
};

const encryptionHash = (encryption: SyncEncryption): string =>
  createHash('sha256').update(`${encryption.salt}\n${encryption.verifier}`).digest('base64url');

const invalid = (reason: string, message: string) => suiteError('INVALID_INPUT', message, { data: { reason } });

/** Thrown inside a run whose manifest's encryption changed: the key is dropped and the run stops, without an error. */
class PassphraseNeeded extends Error {}

export function createSyncService(deps: SyncServiceDeps): SyncService {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const run = deps.run ?? runSync;
  const watch = deps.watch ?? ((root: string, onChange: () => void) => watchSyncFolder(root, onChange));

  let key: SyncKey | null = null;
  let error: SuiteError | null = null;
  let skipped = 0;
  let failures = 0;
  let retryAt = 0;
  let running: Promise<void> | null = null;
  let queued = false;
  let controller: AbortController | null = null;
  let timer: NodeJS.Timeout | null = null;
  let poll: NodeJS.Timeout | null = null;
  let watcher: SyncWatcher | null = null;
  let offChanges: (() => void) | null = null;
  /** After close: a run still on its way touches nothing more. */
  let closed = false;

  const config = (): SyncConfigRecord | null => store.sync.config.get();
  const rootOf = async (record: SyncConfigRecord): Promise<SyncRoot> => ({
    path: record.path,
    realPath: await deps.grants.require('sync', record.path),
  });
  const needsPassphrase = (record: SyncConfigRecord): boolean => record.secrets === 'encrypt' && key === null;

  function status(): SyncStatus {
    const record = config();
    if (record === null)
      return {
        state: 'off',
        target: null,
        scopes: [...SYNC_SCOPES],
        secrets: 'exclude',
        hasPassphrase: false,
        passphraseSaved: false,
        machine: null,
        lastSyncAt: null,
        error: null,
        skipped: 0,
        items: { conflicts: 0, held: 0 },
        git: null,
      };
    const items = store.sync.items.list();
    return {
      state: needsPassphrase(record) ? 'needsPassphrase' : running ? 'syncing' : error ? 'error' : 'idle',
      target: { kind: record.kind, path: record.path },
      scopes: [...record.scopes],
      secrets: record.secrets,
      hasPassphrase: key !== null,
      passphraseSaved: record.passphraseCiphertext !== null,
      machine: { id: record.machineId, label: record.machineLabel },
      lastSyncAt: record.lastSyncAt,
      error,
      skipped,
      items: {
        conflicts: items.filter((i) => i.type === 'conflict').length,
        held: items.filter((i) => i.type === 'held').length,
      },
      git: null,
    };
  }

  const changed = (): void => deps.events.broadcast('sync.changed', status());

  /** The holds and secrets for a run: the key only while secrets are encrypted. */
  const hooksFor = (record: SyncConfigRecord) =>
    deps.runHooks?.(record.secrets === 'encrypt' ? key : null) ?? Promise.resolve({});

  const engineBase = (record: SyncConfigRecord) => ({
    store,
    fileOptions: deps.fileOptions,
    validateConnection: deps.validateConnection,
    now,
    logger: deps.logger,
    ...(deps.onEndpointChanged ? { onEndpointChanged: deps.onEndpointChanged } : {}),
    ...(deps.onDeleted ? { onDeleted: deps.onDeleted } : {}),
    machine: { id: record.machineId, label: record.machineLabel },
  });

  /** One run, as configured now; records its outcome. */
  async function runOnce(): Promise<void> {
    if (closed) return;
    const record = config();
    if (record === null || needsPassphrase(record)) return;
    const abort = new AbortController();
    controller = abort;
    try {
      const root = await rootOf(record);
      const pin = pinOf(record);
      const folder = folderTransport(root, () => pin.version || null);
      // A manifest whose encryption changed since the passphrase opened it drops the key (plan §3.3 "Pinning").
      const transport: Transport = {
        ...folder,
        async read(signal) {
          const snapshot = await folder.read(signal);
          const encryption = snapshot.manifest.encryption;
          if (key !== null && (encryption === null || encryptionHash(encryption) !== pin.encryption)) {
            key = null;
            throw new PassphraseNeeded();
          }
          return snapshot;
        },
      };
      const hooks = (await hooksFor(record)) ?? {};
      const report = await run(
        { ...engineBase(record), ...hooks, events: deps.events, kinds: kindsOf(record.scopes) },
        transport,
        abort.signal,
      );
      if (closed) return;
      skipped = report.skipped;
      error = null;
      failures = 0;
      retryAt = 0;
      const latest = config();
      if (latest !== null && latest.path === record.path)
        store.sync.config.set({
          ...latest,
          lastSyncAt: now().toISOString(),
          manifestPin: JSON.stringify({ ...pinOf(latest), version: Math.max(pin.version, report.manifestVersion) }),
        });
    } catch (cause) {
      if (cause instanceof PassphraseNeeded || abort.signal.aborted || closed) return;
      error = toSuiteError(cause);
      failures++;
      const minutes = SYNC_TIMING.backoffMinutes[Math.min(failures, SYNC_TIMING.backoffMinutes.length) - 1] ?? 15;
      retryAt = now().getTime() + minutes * 60_000;
      schedule(minutes * 60_000, true);
      deps.logger.warn('A sync run failed', {
        code: error.code,
        reason: (error.data as { reason?: unknown } | undefined)?.reason,
      });
    } finally {
      if (controller === abort) controller = null;
    }
  }

  /** Runs now, or after the run under way (once, however often asked); resolves when idle. */
  function trigger(): Promise<void> {
    if (running) {
      queued = true;
      return running;
    }
    running = (async () => {
      changed();
      do {
        queued = false;
        await runOnce();
      } while (queued && !closed && config() !== null);
      running = null;
      if (!closed) changed();
    })();
    return running;
  }

  /** An automatic run after `ms`; one waiting sooner stays, and a backoff isn't hurried. */
  function schedule(ms: number, retry = false): void {
    if (closed || config() === null) return;
    const at = Math.max(now().getTime() + ms, retry ? 0 : retryAt);
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void trigger();
    }, at - now().getTime());
    timer.unref?.();
  }

  function stopWatching(): void {
    watcher?.close();
    watcher = null;
    if (poll !== null) clearInterval(poll);
    poll = null;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    offChanges?.();
    offChanges = null;
  }

  function startWatching(record: SyncConfigRecord): void {
    stopWatching();
    watcher = watch(record.path, () => schedule(SYNC_TIMING.folderMs));
    // The poll covers a folder that sends no events; a run already due or under way, or a backoff, needs none.
    poll = setInterval(() => {
      if (timer === null && running === null && now().getTime() >= retryAt) void trigger();
    }, SYNC_TIMING.pollMs);
    poll.unref?.();
    offChanges = store.onChange(() => schedule(SYNC_TIMING.localMs));
  }

  /** The folder's realpath after main's grant: INVALID_INPUT `notChosen` without one. */
  async function checkedFolder(target: SyncTarget): Promise<SyncRoot> {
    const realPath = await deps.grants.require('sync', target.path, 'Choose the folder again in Settings → Sync');
    const info = await lstat(realPath).catch(() => null);
    if (!info?.isDirectory()) throw invalid('notChosen', 'Choose a folder to sync with');
    return { path: target.path, realPath: await realpath(realPath) };
  }

  /** Joins a folder with a manifest, or starts an empty one; refuses anything else. */
  async function prepareFolder(root: SyncRoot): Promise<void> {
    const names = await readdir(root.realPath);
    if (names.includes(MANIFEST_FILE)) {
      await readManifest(root, null).catch((cause: unknown) => {
        if (isSuiteError(cause) && (cause.data as { reason?: unknown } | undefined)?.reason === 'formatTooNew')
          throw invalid('formatTooNew', 'The sync folder was written by a newer version');
        throw cause;
      });
      return;
    }
    // A cloud client's own files (.DS_Store, .dropbox) don't make a folder non-empty.
    if (names.some((name) => !name.startsWith('.')))
      throw invalid('notEmpty', 'Choose an empty folder, or one another computer already syncs with');
    await writeManifest(root, {
      format: 'suite-sync',
      version: SYNC_FORMAT_VERSION,
      createdAt: now().toISOString(),
      encryption: null,
    });
  }

  /** The passphrase sealed by main, or null on a weak or missing keyring. */
  async function sealPassphrase(passphrase: string): Promise<{ ciphertext: string; backend: string } | null> {
    const keyring = await deps.secrets.status().catch(() => ({ available: false, weak: true, backend: '' }));
    return keyring.available && !keyring.weak ? deps.secrets.encrypt(passphrase) : null;
  }

  /** A replace waiting to finish (plan §3.3): the new encryption block, and the new passphrase sealed by main. */
  interface Pending {
    encryption: SyncEncryption;
    passphraseCiphertext: string | null;
    passphraseBackend: string | null;
  }
  const pendingOf = (record: SyncConfigRecord): Pending | null => {
    try {
      const value = JSON.parse(record.replacePending ?? 'null') as Partial<Pending> | null;
      const encryption = EncryptionSchema.safeParse(value?.encryption);
      return value && encryption.success
        ? {
            encryption: encryption.data,
            passphraseCiphertext: value.passphraseCiphertext ?? null,
            passphraseBackend: value.passphraseBackend ?? null,
          }
        : null;
    } catch {
      return null;
    }
  };

  /**
   * Re-seals every connection value in the folder that opens with `from` under `to`, whichever computer stored it;
   * values that already open with `to` (a replace resumed) or with neither stay as they are. Entity files first.
   */
  async function reseal(root: SyncRoot, record: SyncConfigRecord, from: SyncKey, to: SyncKey): Promise<void> {
    const snapshot = await readTarget(root, { versionPin: pinOf(record).version || null });
    for (const envelope of snapshot.entries.values()) {
      if (envelope.kind !== 'connection' || envelope.secrets === undefined) continue;
      const portable = PortableConnectionSchema.safeParse(envelope.data);
      if (!portable.success) continue;
      const endpoint = endpointOf(portable.data);
      let touched = false;
      const secrets = { ...envelope.secrets };
      for (const [name, sealed] of Object.entries(secrets)) {
        const aad = secretAad(envelope.id, name, endpoint);
        const plain = open(from, sealed, aad);
        if (plain === null) continue;
        secrets[name] = seal(to, plain, aad);
        touched = true;
      }
      if (touched) await writeEntity(root, { ...envelope, secrets });
    }
  }

  /** Finishes a replace: the files, then the manifest last, then the new passphrase here. */
  async function finishReplace(
    root: SyncRoot,
    record: SyncConfigRecord,
    from: SyncKey,
    to: SyncKey,
    pending: Pending,
  ): Promise<void> {
    const manifest = await readManifest(root, pinOf(record).version || null);
    if (from !== to) await reseal(root, record, from, to);
    await writeManifest(root, { ...manifest, encryption: pending.encryption });
    key = to;
    const latest = config() ?? record;
    store.sync.config.set({
      ...latest,
      passphraseCiphertext: pending.passphraseCiphertext,
      passphraseBackend: pending.passphraseBackend,
      manifestPin: JSON.stringify({ ...pinOf(latest), encryption: encryptionHash(pending.encryption) }),
      replacePending: null,
    });
  }

  /**
   * `replace` (plan §3.3): a new salt and verifier, every value in the folder re-sealed, the manifest written last and
   * the old key kept until then. The new block and the sealed new passphrase wait in the config, so a restart finishes
   * the step (start).
   */
  async function replacePassphrase(record: SyncConfigRecord, current: SyncKey, passphrase: string): Promise<void> {
    const root = await rootOf(record);
    const salt = newSalt();
    const next = await deriveKey(passphrase, salt);
    const sealed = await sealPassphrase(passphrase);
    const pending: Pending = {
      encryption: newEncryption(next, salt),
      passphraseCiphertext: sealed?.ciphertext ?? null,
      passphraseBackend: sealed?.backend ?? null,
    };
    store.sync.config.set({ ...record, replacePending: JSON.stringify(pending) });
    await finishReplace(root, { ...record, replacePending: JSON.stringify(pending) }, current, next, pending);
  }

  /** A passphrase main sealed, as a key for `encryption`, or null when it doesn't open it. */
  async function keyFor(ciphertext: string, encryption: SyncEncryption): Promise<SyncKey | null> {
    const opened = await deriveKey(await deps.secrets.decrypt(ciphertext), encryption.salt);
    return opensVerifier(opened, encryption) ? opened : null;
  }

  /**
   * At start: the saved passphrase's key, while the manifest is the one it opened (the pin), and a replace left
   * unfinished finished: its files and manifest with the old key, or only the config when the manifest was written.
   */
  async function openSaved(record: SyncConfigRecord): Promise<void> {
    const root = await rootOf(record);
    const manifest = await readManifest(root, pinOf(record).version || null);
    const encryption = manifest.encryption;
    const pending = pendingOf(record);
    if (encryption === null) return;
    if (pending?.passphraseCiphertext && encryptionHash(encryption) === encryptionHash(pending.encryption)) {
      const next = await keyFor(pending.passphraseCiphertext, encryption);
      if (next !== null) await finishReplace(root, record, next, next, pending);
      return;
    }
    if (record.passphraseCiphertext === null || encryptionHash(encryption) !== pinOf(record).encryption) return;
    key = await keyFor(record.passphraseCiphertext, encryption);
    if (key !== null && pending?.passphraseCiphertext) {
      const next = await keyFor(pending.passphraseCiphertext, pending.encryption);
      if (next !== null) await finishReplace(root, record, key, next, pending);
    }
  }

  return {
    status,

    async configure({ target, scopes, secrets }) {
      if (target.kind === 'git')
        throw suiteError('UNSUPPORTED', 'Syncing through a git repository arrives in a later version');
      const root = await checkedFolder(target);
      await prepareFolder(root);
      const previous = config();
      const same = previous !== null && previous.kind === target.kind && previous.path === target.path;
      if (!same) {
        controller?.abort();
        // The bases, items and passphrase belong to the folder they came from.
        store.sync.entities.clear();
        store.sync.items.clear();
        key = null;
        error = null;
        failures = 0;
        retryAt = 0;
        if (previous !== null) deps.grants.revoke('sync', previous.path);
      }
      const record: SyncConfigRecord = {
        kind: target.kind,
        path: target.path,
        scopes: SYNC_SCOPES.filter((s) => scopes.includes(s)),
        secrets,
        machineId: previous?.machineId ?? randomUUID(),
        machineLabel: (deps.hostname ?? osHostname)().slice(0, 64),
        passphraseCiphertext: same ? previous.passphraseCiphertext : null,
        passphraseBackend: same ? previous.passphraseBackend : null,
        manifestPin: same ? previous.manifestPin : null,
        replacePending: same ? previous.replacePending : null,
        lastSyncAt: same ? previous.lastSyncAt : null,
      };
      store.sync.config.set(record);
      startWatching(record);
      schedule(0);
      changed();
      return status();
    },

    async disable() {
      const record = config();
      stopWatching();
      controller?.abort();
      await running?.catch(() => undefined);
      store.sync.clear();
      if (record !== null) deps.grants.revoke('sync', record.path);
      key = null;
      error = null;
      skipped = 0;
      failures = 0;
      retryAt = 0;
      changed();
      return status();
    },

    async now() {
      if (config() === null) throw suiteError('UNSUPPORTED', 'Sync is off');
      retryAt = 0;
      await trigger();
      return status();
    },

    async setPassphrase(passphrase, replace = false) {
      const record = config();
      if (record === null) throw suiteError('UNSUPPORTED', 'Sync is off');
      if (replace) {
        if (passphrase === null) throw invalid('passphraseUnknown', 'Enter the new passphrase');
        if (key === null)
          throw invalid('passphraseUnknown', 'Enter the current passphrase on this computer first');
        await replacePassphrase(record, key, passphrase);
        changed();
        return status();
      }
      if (passphrase === null) {
        key = null;
        store.sync.config.set({ ...record, passphraseCiphertext: null, passphraseBackend: null });
        changed();
        return status();
      }
      const root = await rootOf(record);
      const manifest = await readManifest(root, pinOf(record).version || null);
      let opened: SyncKey;
      let encryption: SyncEncryption;
      if (manifest.encryption === null) {
        const salt = newSalt();
        opened = await deriveKey(passphrase, salt);
        encryption = newEncryption(opened, salt);
      } else {
        encryption = manifest.encryption;
        opened = await deriveKey(passphrase, encryption.salt);
        // Checked before anything is written or stored (Q6).
        if (!opensVerifier(opened, encryption))
          throw invalid('wrongPassphrase', "That passphrase doesn't open this sync folder");
      }
      const sealed = await sealPassphrase(passphrase);
      if (manifest.encryption === null) await writeManifest(root, { ...manifest, encryption });
      key = opened;
      store.sync.config.set({
        ...record,
        passphraseCiphertext: sealed?.ciphertext ?? null,
        passphraseBackend: sealed?.backend ?? null,
        manifestPin: JSON.stringify({ ...pinOf(record), encryption: encryptionHash(encryption) }),
      });
      schedule(0);
      changed();
      return status();
    },

    items() {
      return store.sync.items.list().map((item) => {
        const data = JSON.parse(item.data) as ItemData;
        return {
          id: item.id,
          type: item.type,
          entity: { kind: item.kind, id: item.entityId, name: data.name.slice(0, 256) },
          reasons: data.reasons,
          local: data.local,
          remote: data.remote,
          changes: data.changes,
          at: item.at,
        };
      });
    },

    async resolve(itemIds, keep) {
      const record = config();
      if (record === null) throw suiteError('UNSUPPORTED', 'Sync is off');
      await resolveItems({ ...engineBase(record), ...(await hooksFor(record)) }, itemIds, keep);
      schedule(0);
      changed();
      return status();
    },

    async start() {
      const record = config();
      if (record === null) return;
      try {
        await openSaved(record);
      } catch (cause) {
        // The folder or the keyring isn't there now: sync asks for the passphrase, or fails its next run.
        deps.logger.warn('The sync passphrase could not be opened', { code: toSuiteError(cause).code });
      }
      await rootOf(record)
        .then(cleanTemp)
        .catch(() => undefined);
      startWatching(record);
      schedule(0);
    },

    close() {
      closed = true;
      stopWatching();
      controller?.abort();
    },
  };
}

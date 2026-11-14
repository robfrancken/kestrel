import { lstat, open, rm } from 'node:fs/promises';
import path from 'node:path';

import {
  SERVICE_LOG_BYTES,
  suiteError,
  type NativeService,
  type RiskClass,
  type SiteServiceNative,
} from '@suite/contracts';
import { isLoopback, type LocalUiRoute } from '@suite/egress';
import type { OriginPort } from '@suite/rpc';

import { readTextNoFollow } from '#core/files/read';
import { redactTexts } from '#core/util/redact';
import { killPidTree, spawnInGroup } from '#core/jobs/process-tree';
import { parseEnv } from '#core/projects/detect';
import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import {
  folderBytes,
  installedRuntimes,
  MANIFEST,
  type InstalledRuntime,
  type ManifestEntry,
} from '#core/runtimes/managed';
import type { CoreServices } from '#core/services';
import type { AppStore, NativeServiceRow, SiteRecord } from '#core/store/types';
import { commandFor } from '../argv';
import { processIdentity } from '#core/jobs/identity';
import { spawn } from '#core/util/host';
import { lineOf } from '../managed';
import { answersOnLoopback, LOOPBACK_PURPOSE, loopbackProbe, type PortProbe } from '../ports';
import { envLines } from '../services/env-lines';
import { logLines } from '../services/view';
import { isAlive, spawnSiteProcess } from '../spawn';
import { sitesError } from '../view';
import { localUisOf } from '../local-uis';
import {
  choosePorts,
  chooseUiTarget,
  nativeFolders,
  type Argv,
  type NativeContext,
  type NativeKind,
} from './config';
import { ownerUid, runFolder } from './folders';
import { mailpit, mailpitUnread } from './mailpit';
import { mariadb } from './mariadb';
import { mysql } from './mysql';
import { postgres } from './postgres';
import { redis } from './redis';
import { s3 } from './s3';
import { localS3KeysOf, type LocalS3KeyStore } from './s3-keys';
import { createNativeSupervisor, type NativeSupervisor } from './supervise';

// sites.native.* (local sites Phase 3 plan §3.3; SITES-17): one instance per kind and line for the whole user, listed
// for every line the pinned manifest has, available where it has a build for this computer. An instance runs a managed
// runtime (serviceNotInstalled until it is installed), starts after the `execute` rung, keeps the ports it got at its
// first start, and is used by the sites whose `.env` points at it (a loopback host on its port), which start it before
// themselves. Remove forgets it and keeps its data; with its data, it is `destructive` and needs the id typed. The
// `.env` lines are shown with Copy, never written, and carry no password (there is none). A site's `.env` is read for
// its service hosts and ports only: never DB_PASSWORD or any other value.
//
// #886's follow-up: a kind's web UI (Mailpit's, RustFS's console) listens on a hidden loopback port, chosen afresh at
// every start and kept on the record, and the router serves the advertised `uiPort` in front of it with a Host check
// while the instance is up. An instance last started before this listens on `uiPort` itself until its next start.

/** The kinds this core runs; MySQL, MariaDB and Redis arrive with WP 13.17b, S3 storage with WP 13.25 (B8). */
const KINDS: readonly NativeKind[] = [mysql, mariadb, postgres, redis, mailpit, s3];

/** The `.env` keys that say which service a site uses. */
const ENV_KEYS = [
  'DB_CONNECTION',
  'DB_HOST',
  'DB_PORT',
  'REDIS_HOST',
  'REDIS_PORT',
  'MAIL_HOST',
  'MAIL_PORT',
  'AWS_ENDPOINT',
] as const;
export type ServiceEnv = Partial<Record<(typeof ENV_KEYS)[number], string>>;
/** The largest site `.env` the core reads. */
export const ENV_MAX_BYTES = 1024 * 1024;

const DRIVERS: Partial<Record<NativeKind['kind'], readonly string[]>> = {
  postgres: ['pgsql'],
  mysql: ['mysql'],
  mariadb: ['mariadb', 'mysql'],
};

interface Definition {
  id: string;
  kind: NativeKind;
  line: string;
  /** The manifest has a build of this line for this OS and CPU. */
  available: boolean;
}

export interface NativeApproval {
  riskClass: Extract<RiskClass, 'execute' | 'destructive'>;
  target: string;
  summary: string;
}

export interface NativeServiceDeps {
  dataDir: string;
  platform: NodeJS.Platform;
  arch: string;
  store: Pick<AppStore, 'nativeServices' | 'settings' | 'sites'>;
  supervisor: NativeSupervisor;
  installed(): Promise<InstalledRuntime[]>;
  manifest?: readonly ManifestEntry[];
  approve(request: NativeApproval, origin: OriginPort, signal: AbortSignal): Promise<void>;
  /** True when a loopback port is free. */
  probe: PortProbe;
  /** Mailpit's unread count on the port its UI listens on, or null. */
  unread(uiPort: number): Promise<number | null>;
  /** #886's follow-up: the router's routes to the web UIs of the instances that are up, each time they change. */
  uis?(routes: LocalUiRoute[]): void;
  /** B8: this computer's S3 key pair, made the first time an S3 instance starts. */
  s3Keys: Pick<LocalS3KeyStore, 'accessKeyId' | 'ensure' | 'secretKey'>;
  /** The service keys of a site's `.env`. */
  siteEnv(rootPath: string): Promise<ServiceEnv>;
  changed(id: string): void;
}

export interface NativeServices {
  list(): Promise<NativeService[]>;
  start(id: string, origin: OriginPort, signal: AbortSignal): Promise<NativeService>;
  stop(id: string): Promise<NativeService>;
  logs(id: string, tail?: number): Promise<{ lines: string[]; truncated: boolean }>;
  remove(
    id: string,
    data: boolean,
    typed: string | undefined,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<void>;
  /** Starts every installed instance the site's `.env` points at that isn't running (§3.3: before the site). */
  ensureFor(site: SiteRecord, origin: OriginPort, signal: AbortSignal): Promise<void>;
  /** The instances the site's `.env` points at, for its Services tab. */
  usedBy(site: SiteRecord): Promise<SiteServiceNative[]>;
  /** Whether a running instance runs a program inside `dir`: a managed runtime in use. */
  uses(dir: string): boolean;
  /**
   * B8: a running S3 instance's port, for its buckets. NOT_FOUND for an unknown id, UNSUPPORTED for another kind,
   * `serviceNotRunning` when it isn't up.
   */
  s3Port(id: string): Promise<number>;
  /** Core start: re-adopts what the last core left running, by identity. */
  adopt(): Promise<void>;
  close(): void;
}

/** The service keys of a site's `.env`; nothing when it has none, or it is a link (read without following). */
export async function readServiceEnv(rootPath: string): Promise<ServiceEnv> {
  const text = await readTextNoFollow(path.join(rootPath, '.env'), ENV_MAX_BYTES);
  return text === null ? {} : parseEnv(text, ENV_KEYS);
}

/** Whether a site's `.env` points at this instance: a loopback host on its port (and the database's driver). */
export function pointsAt(kind: NativeKind['kind'], env: ServiceEnv, port: number): boolean {
  const loopback = (host: string | undefined) => host !== undefined && isLoopback(host);
  const on = (value: string | undefined) => value !== undefined && Number(value) === port;
  switch (kind) {
    case 'postgres':
    case 'mysql':
    case 'mariadb':
      return (
        (DRIVERS[kind] ?? []).includes(env.DB_CONNECTION ?? '') && loopback(env.DB_HOST) && on(env.DB_PORT)
      );
    case 'redis':
      return loopback(env.REDIS_HOST) && on(env.REDIS_PORT);
    case 'mailpit':
      return loopback(env.MAIL_HOST) && on(env.MAIL_PORT);
    case 's3': {
      // B8: AWS_ENDPOINT, http://127.0.0.1:<port>.
      const endpoint = URL.parse(env.AWS_ENDPOINT ?? '');
      return endpoint?.protocol === 'http:' && loopback(endpoint.hostname) && on(endpoint.port);
    }
  }
}

/** The newest log lines: the file's last MiB at most, never through a link. */
async function logTail(file: string, tail: number): Promise<{ lines: string[]; truncated: boolean }> {
  const info = await lstat(file).catch(() => null);
  if (!info?.isFile()) return { lines: [], truncated: false };
  const handle = await open(file, 'r');
  try {
    const from = Math.max(0, info.size - SERVICE_LOG_BYTES);
    const buffer = Buffer.alloc(info.size - from);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
    let text = buffer.subarray(0, bytesRead).toString('utf8');
    // Started mid-file: the first line is a piece of one.
    if (from > 0) text = text.slice(text.indexOf('\n') + 1);
    const read = logLines(text);
    const truncated = read.truncated || from > 0 || read.lines.length > tail;
    return { lines: read.lines.slice(-tail), truncated };
  } finally {
    await handle.close();
  }
}

export function createNativeService(deps: NativeServiceDeps): NativeServices {
  const manifest = deps.manifest ?? MANIFEST;
  const { store, supervisor, dataDir } = deps;
  const queues = new Map<string, Promise<unknown>>();
  /** The queue every first start's port choice waits in: no instance id looks like it. */
  const CLAIMS = '*claims';
  /** Re-adoption at core start: every call waits for it, so a state never reads stopped while it is adopted. */
  let adopted: Promise<void> = Promise.resolve();

  /** Work on one instance runs one at a time: two starts at once make one instance. */
  function serialized<T>(id: string, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(id) ?? Promise.resolve()).then(work, work);
    queues.set(
      id,
      run.catch(() => undefined),
    );
    return run;
  }

  function definitions(): Definition[] {
    return KINDS.flatMap((kind) => {
      const entries = manifest.filter((entry) => entry.kind === kind.kind);
      const lines = [...new Set(entries.map((entry) => entry.line))].sort((a, b) => Number(a) - Number(b));
      return lines.map((line) => ({
        id: `${kind.kind}-${line}`,
        kind,
        line,
        available: entries.some(
          (entry) => entry.line === line && entry.os === deps.platform && entry.arch === deps.arch,
        ),
      }));
    });
  }

  function definitionOf(id: string): Definition {
    const found = definitions().find((definition) => definition.id === id);
    if (!found) throw suiteError('NOT_FOUND', `No native service ${id}`);
    return found;
  }

  /** The installed runtime of the definition's line, the newest. */
  const runtimeOf = (
    definition: Definition,
    installed: readonly InstalledRuntime[],
  ): InstalledRuntime | null =>
    installed
      .filter(
        (runtime) =>
          runtime.kind === definition.kind.kind && lineOf(runtime.kind, runtime.version) === definition.line,
      )
      .at(-1) ?? null;

  const rowOf = (id: string): NativeServiceRow | undefined =>
    store.nativeServices.list().find((row) => row.id === id);

  const contextOf = (
    definition: Definition,
    row: NativeServiceRow,
    runtime: InstalledRuntime,
  ): NativeContext => {
    const folders = nativeFolders(dataDir, definition.id);
    return {
      id: definition.id,
      kind: definition.kind.kind,
      line: definition.line,
      version: runtime.version,
      bin: runtime.bin,
      ...folders,
      // Short enough for a socket path, or a private folder under /tmp (folders.ts).
      run: runFolder(folders.run, deps.platform, ownerUid()),
      port: row.port,
      // Where the UI listens: its hidden port, which the router fronts on `row.uiPort`.
      uiPort: row.uiTarget ?? row.uiPort,
      platform: deps.platform,
    };
  };

  /** Every port the instances hold: their own, their UIs' advertised ones and the hidden ones behind them. */
  const heldPorts = (rows: readonly NativeServiceRow[]): Set<number> =>
    new Set(
      rows.flatMap((row) =>
        [row.port, row.uiPort, row.uiTarget].filter((port): port is number => port !== null),
      ),
    );

  /**
   * The instance's record, made at its first start with its ports. One per kind and line (the #329 note): the records
   * are read and written with no await between, so nothing else in this core runs in between, and a data folder has
   * one core. A stray record of the same kind and line under another id goes. Claims run one at a time (CLAIMS), so
   * two lines started together never both take the port that was free.
   */
  async function claim(definition: Definition, runtime: InstalledRuntime): Promise<NativeServiceRow> {
    const existing = rowOf(definition.id);
    if (existing) {
      const row = { ...existing, version: runtime.version };
      store.nativeServices.put(row);
      return row;
    }
    const ports = await choosePorts(
      definition.kind,
      store.settings.get(),
      heldPorts(store.nativeServices.list()),
      deps.probe,
    );
    const rows = store.nativeServices.list();
    for (const stray of rows)
      if (stray.kind === definition.kind.kind && stray.line === definition.line && stray.id !== definition.id)
        store.nativeServices.remove(stray.id);
    const raced = rows.find((row) => row.id === definition.id);
    if (raced) return raced;
    const row: NativeServiceRow = {
      id: definition.id,
      kind: definition.kind.kind,
      line: definition.line,
      version: runtime.version,
      port: ports.port,
      uiPort: ports.uiPort,
      uiTarget: null,
      pid: null,
      startedAt: null,
      program: null,
      stopRequested: false,
      createdAt: new Date().toISOString(),
    };
    store.nativeServices.put(row);
    return row;
  }

  /** #886's follow-up: a fresh hidden port for the instance's web UI, past every port the instances hold. */
  async function withUiTarget(row: NativeServiceRow): Promise<NativeServiceRow> {
    if (row.uiPort === null) return row;
    const others = store.nativeServices.list().filter((other) => other.id !== row.id);
    const taken = heldPorts([...others, { ...row, uiTarget: null }]);
    const next = { ...row, uiTarget: await chooseUiTarget(store.settings.get(), taken, deps.probe) };
    store.nativeServices.put(next);
    return next;
  }

  /** Sends the router a route to each up instance's web UI, from its advertised port to the hidden one. */
  function publishUis(): void {
    deps.uis?.(
      store.nativeServices
        .list()
        .flatMap((row) =>
          row.uiPort !== null && row.uiTarget !== null && isUp(row.id)
            ? [{ id: `native:${row.id}`, port: row.uiPort, target: row.uiTarget }]
            : [],
        ),
    );
  }

  const portOf = (definition: Definition): { port: number; uiPort: number | null } => {
    const row = rowOf(definition.id);
    return row ? { port: row.port, uiPort: row.uiPort } : definition.kind.standard;
  };

  async function viewOf(
    definition: Definition,
    installed: readonly InstalledRuntime[],
    usedBy: string[],
  ): Promise<NativeService> {
    const runtime = runtimeOf(definition, installed);
    const { port, uiPort } = portOf(definition);
    const live = supervisor.state(definition.id);
    const state = runtime === null ? 'notInstalled' : live.state;
    const kind = definition.kind.kind;
    return {
      id: definition.id,
      kind,
      line: definition.line,
      version: runtime?.version ?? null,
      available: definition.available,
      state,
      port: definition.available ? port : null,
      uiPort: definition.available ? uiPort : null,
      dataBytes: runtime === null ? null : await folderBytes(nativeFolders(dataDir, definition.id).data),
      problem: definition.available && runtime === null ? 'serviceNotInstalled' : live.problem,
      usedBy,
      env: envOf(kind, port),
      unread:
        kind === 'mailpit' && state === 'running' && uiPort !== null
          ? await deps.unread(rowOf(definition.id)?.uiTarget ?? uiPort)
          : null,
    };
  }

  /** An S3 instance's lines once this computer has its pair, and none before: they would name no key. */
  function envOf(kind: NativeKind['kind'], port: number): NativeService['env'] {
    if (kind !== 's3') return envLines(kind, port, null);
    const accessKeyId = deps.s3Keys.accessKeyId();
    return accessKeyId === null ? [] : envLines(kind, port, null, accessKeyId);
  }

  async function view(id: string): Promise<NativeService> {
    const installed = await deps.installed();
    const users: string[] = [];
    for (const site of await sitesEnv())
      if (pointedAt(site.env, installed).some((definition) => definition.id === id)) users.push(site.id);
    return viewOf(definitionOf(id), installed, users);
  }

  /**
   * The instances a site's `.env` points at, one per kind: one with a record goes by the port it keeps; until one has
   * started, the newest installed line goes by its kind's standard port, unless another instance's record holds that
   * port. One database answers a `DB_*` triple (review of #355): MySQL and MariaDB both read `DB_CONNECTION=mysql`,
   * so a recorded one wins, then the kind whose own driver it names.
   */
  function pointedAt(env: ServiceEnv, installed: readonly InstalledRuntime[]): Definition[] {
    const held = new Set(store.nativeServices.list().map((row) => row.port));
    const chosen: Definition[] = [];
    for (const kind of KINDS) {
      const matching = definitions().filter(
        (definition) =>
          definition.kind === kind &&
          definition.available &&
          (rowOf(definition.id) !== undefined || !held.has(definition.kind.standard.port)) &&
          pointsAt(kind.kind, env, portOf(definition).port),
      );
      const recorded = matching.filter((definition) => rowOf(definition.id) !== undefined);
      const newest = matching.filter((definition) => runtimeOf(definition, installed) !== null).at(-1);
      chosen.push(...(recorded.length > 0 ? recorded : newest === undefined ? [] : [newest]));
    }
    const databases = chosen.filter((definition) => DRIVERS[definition.kind.kind] !== undefined);
    if (databases.length <= 1) return chosen;
    const rank = (definition: Definition): number =>
      (rowOf(definition.id) === undefined ? 2 : 0) +
      (DRIVERS[definition.kind.kind]?.[0] === env.DB_CONNECTION ? 0 : 1);
    const best = databases.reduce((winner, definition) =>
      rank(definition) < rank(winner) ? definition : winner,
    );
    return chosen.filter((definition) => DRIVERS[definition.kind.kind] === undefined || definition === best);
  }

  const isUp = (id: string): boolean => {
    const { state } = supervisor.state(id);
    return state === 'running' || state === 'starting';
  };

  function start(id: string, origin: OriginPort, signal: AbortSignal): Promise<NativeService> {
    return serialized(id, async () => {
      await adopted;
      const definition = definitionOf(id);
      if (!definition.available)
        throw sitesError(
          'INVALID_INPUT',
          `${id} has no build for this computer: use a Compose service`,
          'notAvailableHere',
        );
      const runtime = runtimeOf(definition, await deps.installed());
      if (runtime === null)
        throw sitesError(
          'INVALID_INPUT',
          `Install ${definition.kind.kind} ${definition.line} first`,
          'serviceNotInstalled',
        );
      if (isUp(id)) return view(id);
      await deps.approve(
        { riskClass: 'execute', target: id, summary: `Start ${id} on 127.0.0.1` },
        origin,
        signal,
      );
      const row = await serialized(CLAIMS, async () => withUiTarget(await claim(definition, runtime)));
      // B8: an S3 instance's first start sets up this computer's pair, which only its environment carries.
      const keys = definition.kind === s3 ? await deps.s3Keys.ensure() : undefined;
      await supervisor.start(
        { ...contextOf(definition, row, runtime), ...(keys ? { keys } : {}) },
        definition.kind,
      );
      publishUis();
      deps.changed(id);
      return view(id);
    });
  }

  async function sitesEnv(): Promise<{ id: string; env: ServiceEnv }[]> {
    return Promise.all(
      store.sites.list().map(async (site) => ({ id: site.id, env: await deps.siteEnv(site.rootPath) })),
    );
  }

  return {
    async list() {
      await adopted;
      const installed = await deps.installed();
      const users = new Map<string, string[]>();
      for (const site of await sitesEnv())
        for (const definition of pointedAt(site.env, installed))
          users.set(definition.id, [...(users.get(definition.id) ?? []), site.id]);
      return Promise.all(
        definitions().map((definition) => viewOf(definition, installed, users.get(definition.id) ?? [])),
      );
    },

    start,

    stop: (id) =>
      serialized(id, async () => {
        await adopted;
        definitionOf(id);
        await supervisor.stop(id);
        publishUis();
        deps.changed(id);
        return view(id);
      }),

    async logs(id, tail = 200) {
      const definition = definitionOf(id);
      const read = await logTail(nativeFolders(dataDir, id).log, tail);
      // B8: RustFS doesn't print its key, but its log reaches a window, so the key is taken out all the same.
      if (definition.kind !== s3) return read;
      const secret = await deps.s3Keys.secretKey().catch(() => null);
      return secret === null
        ? read
        : { ...read, lines: read.lines.map((line) => redactTexts(line, [secret])) };
    },

    async remove(id, data, typed, origin, signal) {
      definitionOf(id);
      if (data) {
        if (typed !== id) throw suiteError('INVALID_INPUT', `Type ${id} to delete it and its data`);
        await deps.approve(
          { riskClass: 'destructive', target: id, summary: `Delete ${id} and its data` },
          origin,
          signal,
        );
      }
      await serialized(id, async () => {
        await adopted;
        await supervisor.stop(id);
        store.nativeServices.remove(id);
        if (!data) return;
        // Its own folder, never through a link: a link to one elsewhere goes, not what it points at.
        const { dir, run } = nativeFolders(dataDir, id);
        const info = await lstat(dir).catch(() => null);
        if (info !== null) await rm(dir, { recursive: info.isDirectory(), force: true });
        // And the short run folder a deep data folder got for its socket (folders.ts; review of #355), when it is a
        // real folder of the user's.
        const short = runFolder(run, deps.platform, ownerUid());
        const found = short === run ? null : await lstat(short).catch(() => null);
        if (found?.isDirectory() && found.uid === ownerUid())
          await rm(short, { recursive: true, force: true });
      });
      publishUis();
      deps.changed(id);
    },

    async ensureFor(site, origin, signal) {
      await adopted;
      const installed = await deps.installed();
      for (const definition of pointedAt(await deps.siteEnv(site.rootPath), installed))
        if (runtimeOf(definition, installed) !== null && !isUp(definition.id))
          await start(definition.id, origin, signal);
    },

    async usedBy(site) {
      await adopted;
      const installed = await deps.installed();
      return pointedAt(await deps.siteEnv(site.rootPath), installed).map((definition) => ({
        id: definition.id,
        kind: definition.kind.kind,
        state:
          runtimeOf(definition, installed) === null ? 'notInstalled' : supervisor.state(definition.id).state,
        port: portOf(definition).port,
      }));
    },

    uses: (dir) => supervisor.uses(dir),

    async s3Port(id) {
      await adopted;
      const definition = definitionOf(id);
      if (definition.kind !== s3) throw suiteError('UNSUPPORTED', `${id} holds no buckets`);
      if (supervisor.state(id).state !== 'running')
        throw sitesError('INVALID_INPUT', `Start ${id} to see its buckets`, 'serviceNotRunning');
      return portOf(definition).port;
    },

    adopt() {
      const run = (async () => {
        const installed = await deps.installed();
        await supervisor.adopt((row) => {
          const definition = definitions().find((candidate) => candidate.id === row.id);
          const runtime = installed.find(
            (candidate) => candidate.kind === row.kind && candidate.version === row.version,
          );
          return definition && runtime
            ? { ctx: contextOf(definition, row, runtime), kind: definition.kind }
            : null;
        });
        publishUis();
      })();
      // A failed re-adoption is reported by the caller; it never fails the calls that wait for it.
      adopted = run.catch(() => undefined);
      return run;
    },

    close: () => supervisor.close(),
  };
}

/** Runs a command to its end with its output in the log; null when it can't start, or is killed at its deadline. */
function runToEnd(
  argv: Argv,
  options: { cwd: string; env: NodeJS.ProcessEnv; output: number; timeoutMs: number },
): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawnInGroup(argv[0]!, argv.slice(1), {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', options.output, options.output],
    });
    const timer = setTimeout(() => {
      if (child.pid !== undefined) killPidTree(child.pid);
      resolve(null);
    }, options.timeoutMs);
    child.once('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

/** The `local` rung of the approval ladder, as native services and their entities ask it. */
export function nativeApprover(core: CoreServices): NativeServiceDeps['approve'] {
  const { protection } = runtimeInternals(core);
  return async (request, origin, signal) => {
    await protection.requireApproval(
      {
        applet: 'sites',
        riskClass: request.riskClass,
        target: request.target,
        context: { tag: 'local', name: request.target },
        summary: request.summary,
      },
      origin,
      signal,
    );
  };
}

const cores = new WeakMap<CoreServices, NativeServices>();

/** The core's native services, made on first use; at core close it stops what this session started (stopOnQuit). */
export function nativeServiceOf(core: CoreServices): NativeServices {
  const existing = cores.get(core);
  if (existing) return existing;
  const internals = runtimeInternals(core);
  const gate = internals.egress;
  const platform = process.platform;
  const changed = (id: string) => core.events.broadcast('sites.native.changed', { id });
  const supervisor = createNativeSupervisor({
    store: core.store,
    spawn: (argv, options) => spawnSiteProcess(commandFor(argv[0]!, argv.slice(1), platform), options),
    run: runToEnd,
    detached(argv, options) {
      const child = spawn(argv[0]!, argv.slice(1), {
        ...options,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', () => core.logger.warn('Stopping a native service on quit failed', {}));
      child.unref();
    },
    stopTree: killPidTree,
    isAlive,
    identity: (pid) => processIdentity(pid, platform),
    answers: (port) => answersOnLoopback(gate, LOOPBACK_PURPOSE, port),
    changed,
    platform,
  });
  const service = createNativeService({
    dataDir: core.paths.dataDir,
    platform,
    arch: process.arch,
    store: core.store,
    supervisor,
    installed: () => installedRuntimes(core.paths.dataDir),
    approve: nativeApprover(core),
    probe: loopbackProbe(gate, LOOPBACK_PURPOSE),
    unread: (uiPort) => mailpitUnread((url, init) => gate.fetch(url, init, LOOPBACK_PURPOSE), uiPort),
    uis: (routes) => localUisOf(core).set('native', routes),
    s3Keys: localS3KeysOf(core),
    siteEnv: readServiceEnv,
    changed,
  });
  void service.adopt().catch(() => core.logger.warn('Re-adopting native services failed', {}));
  onLifecycle(core, { close: () => service.close() });
  cores.set(core, service);
  return service;
}

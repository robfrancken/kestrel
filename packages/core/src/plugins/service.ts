import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, rmSync } from 'node:fs';
import { lstat, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
  suiteError,
  type DriverInfo,
  type InstalledPlugin,
  type PluginClaims,
  type PluginInstallProblem,
  type PluginInstallStep,
  type PluginProgress,
  type PluginPublisher,
} from '@suite/contracts';
import type { DriverPlatform } from '@suite/driver-api/protocol';
import type { EgressGate } from '@suite/egress';

import type { ExternalDrivers } from '#core/external-drivers';
import type { PathGrants } from '#core/files/path-grants';
import { compareVersions } from '#core/runtimes/constraints';
import type { RuntimeDriverRegistry } from '#core/server/drivers';
import type { EventBus, Logger, MainClient } from '#core/services';
import type { AppStore, PluginInstallRecord } from '#core/store/types';
import { addClaims, claimClash, createClaims } from '#core/server/drivers';
import { downloadVerified, extractArchive, InstallError, renameRetrying } from '#core/util/install';
import { claimsOf, trustHash } from './claims';
import { verifyUnpacked } from './install/verify';
import type { RegistryKey, RegistryService } from './registry';
import type { TrustPromptPlugin } from './registry/trust-text';
import { askTrust } from './trust';
import type { TrustVerdict } from './trust-check';

// The plugin manager's operations (WP 5.2 plan §3.3, §3.5): install from the registry or a .suitedriver file, roll back
// and uninstall. Every check that can refuse an install runs before the trust prompt, and the prompt before any byte is
// downloaded; the rest runs in the background with `plugins.progress`. An install lands in a private partial folder,
// is unpacked and verified there, and moves into `<dataDir>/drivers/<id>/<version>` in one rename (retried on Windows),
// then gets its install record: a crash between the two leaves a folder discovery lists `untrusted`. Uninstall and
// rollback take the driver's descriptors out and stop its process before touching its files.

/** The hosts a GitHub release asset is fetched from: the release, then its redirect to the asset store. */
const RELEASE_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
/** A .suitedriver's limits (`ARCHIVE_LIMITS`). */
const PACKED_MAX = 256 * 1024 * 1024;
const UNPACKED_MAX = 1024 * 1024 * 1024;
const MAX_ENTRIES = 1000;
/** At most this many installs run at once. */
const INSTALLS_MAX = 2;
/** `plugins.progress` at most 4 times a second per install, and at each new step. */
const PROGRESS_MS = 250;

export interface PluginServiceDeps {
  store: AppStore;
  events: Pick<EventBus, 'broadcast'>;
  main: MainClient;
  logger: Pick<Logger, 'warn' | 'info'>;
  dataDir: string;
  gate: EgressGate;
  registry: RegistryService;
  keys: readonly RegistryKey[];
  external: ExternalDrivers;
  drivers: RuntimeDriverRegistry;
  /** The built-in drivers' engines, which no external driver may claim. */
  builtins: readonly DriverInfo[];
  pathGrants: Pick<PathGrants, 'require'>;
  platform: DriverPlatform | null;
  /** Whether a version may run (trust-check.ts). */
  trust: (candidate: { id: string; version: string; manifestSha256: string }) => TrustVerdict;
  /** A test core's loopback registry origin, whose host and port also admit archives. */
  artifactOrigin?: string | null;
  /** The OS the trust prompt is worded for. */
  osPlatform?: NodeJS.Platform;
  /** Test seams. */
  rename?: Parameters<typeof renameRetrying>[2];
  afterPlace?: () => void;
}

export interface PluginService {
  installed(): InstalledPlugin[];
  install(req: { id: string; version: string; windowId: string | null }): Promise<{ installId: string }>;
  installFile(req: { path: string; windowId: string | null }): Promise<{ installId: string }>;
  cancelInstall(installId: string): void;
  rollback(id: string): Promise<void>;
  uninstall(id: string): Promise<void>;
  /** Discovers again (a new list may revoke a version): hosts that changed stop; `plugins.changed`. */
  refresh(): Promise<void>;
  /** Resolves when every running install has ended (tests). */
  idle(): Promise<void>;
}

const invalid = (reason: string, message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason } });

/**
 * At start (plan §3.3): removes what an install left in `partial/`, and records whose folder is gone. Synchronous, so it
 * ends before discovery reads the drivers folder.
 */
export function cleanUpPlugins(dataDir: string, store: Pick<AppStore, 'pluginInstalls'>): void {
  rmSync(partialDir(dataDir), { recursive: true, force: true });
  for (const record of store.pluginInstalls.list())
    if (!existsSync(path.join(dataDir, 'drivers', record.driverId, record.version)))
      store.pluginInstalls.delete(record.driverId, record.version);
}

/** Hidden and control characters, which a message mustn't carry into the renderer as they are. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/**
 * A failed install's detail for the page: an unsafe archive in one fixed sentence, so no entry name in it reaches the
 * renderer (review of #525, L1); other install errors' own fixed words, cut to 200 characters.
 */
function failureDetail(error: unknown): string {
  if (!(error instanceof InstallError)) return 'The driver couldn’t be installed';
  if (error.problem === 'unsafeArchive')
    return 'The archive holds something that could land outside its folder, a link or a device, or is too large, so nothing was installed';
  return error.message.replace(HIDDEN, '?').slice(0, 200);
}

const partialDir = (dataDir: string): string => path.join(dataDir, 'plugins', 'partial');
const byVersionDesc = (a: { version: string }, b: { version: string }): number =>
  compareVersions(b.version, a.version);
const problemOf = (error: unknown): PluginInstallProblem | null => {
  if (error instanceof InstallError)
    return error.problem === 'extractorMissing' ? 'unsafeArchive' : (error.problem as PluginInstallProblem);
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOSPC' || code === 'EDQUOT' ? 'diskFull' : null;
};

export function createPluginService(deps: PluginServiceDeps): PluginService {
  const { store, dataDir } = deps;
  const driversDir = path.join(dataDir, 'drivers');
  /** Driver ids with an operation running. */
  const busy = new Set<string>();
  const installs = new Map<string, { abort: AbortController; done: Promise<void> }>();

  const changed = (ids: string[]) => deps.events.broadcast('plugins.changed', { ids });

  /** Discovery again, and the registry takes its descriptors. */
  async function reload(): Promise<void> {
    deps.drivers.setExternal(await deps.external.reload());
  }

  const recordsOf = (id: string): PluginInstallRecord[] =>
    store.pluginInstalls
      .list()
      .filter((r) => r.driverId === id)
      .sort(byVersionDesc);

  /** The versions of `id` that may run, highest first. */
  async function trustedVersions(id: string): Promise<PluginInstallRecord[]> {
    const out: PluginInstallRecord[] = [];
    for (const record of recordsOf(id)) {
      const present = await lstat(path.join(driversDir, id, record.version)).catch(() => null);
      if (present && deps.trust({ id, version: record.version, manifestSha256: record.manifestSha256 }).ok)
        out.push(record);
    }
    return out;
  }

  /**
   * Why `claims` can't be installed: an engine, URL scheme or file extension a built-in, another recorded driver or
   * another driver on disk (recorded or not) already claims (the registry's own `claimClash`; review of #525, L4).
   */
  function engineTaken(id: string, claims: PluginClaims): string | null {
    const taken = createClaims(deps.builtins);
    for (const record of store.pluginInstalls.list().filter((r) => r.driverId !== id))
      record.claims.engines.forEach((engine, i) =>
        addClaims(taken, {
          engine: engine.engine,
          urlSchemes: i === 0 ? record.claims.urlSchemes : [],
          fileExtensions: i === 0 ? record.claims.fileExtensions : [],
        }),
      );
    for (const descriptor of deps.external.descriptors)
      if (descriptor.info.external?.driverId !== id) addClaims(taken, descriptor.info);
    for (const [i, engine] of claims.engines.entries()) {
      const clash = claimClash(taken, {
        engine: engine.engine,
        urlSchemes: i === 0 ? claims.urlSchemes : [],
        fileExtensions: i === 0 ? claims.fileExtensions : [],
      });
      if (clash !== null) return clash;
    }
    return null;
  }

  const busyError = () =>
    suiteError('INVALID_INPUT', 'Another operation on drivers is running; try again when it ends', {
      data: { reason: 'busy' },
    });

  /** Takes `id`, refusing `busy` when an operation on it runs. */
  function claim(id: string): void {
    if (busy.has(id)) throw busyError();
    busy.add(id);
  }

  /** At most INSTALLS_MAX installs at once; uninstall and rollback aren't held back by them (review of #525). */
  function installSlot(): void {
    if (installs.size >= INSTALLS_MAX) throw busyError();
  }

  /**
   * The publisher's GitHub account must stay the same across updates: a changed one (a renamed or re-registered
   * login) is refused until the driver is uninstalled (review of #525, L2, the coordinator's decision).
   */
  function refusePublisherChange(id: string, githubId: number): void {
    const previous = recordsOf(id).find((r) => r.source === 'registry' && r.publisherGithubId != null);
    if (previous && previous.publisherGithubId !== githubId)
      throw suiteError('INVALID_INPUT', 'This driver’s publisher changed: uninstall it first');
  }

  /** A running install's progress: each new step at once, the rest at most 4 a second. */
  function progressOf(installId: string) {
    let last = 0;
    let lastStep: PluginInstallStep | null = null;
    const state: PluginProgress = {
      installId,
      id: null,
      version: null,
      step: 'trust',
      state: 'running',
      received: 0,
      total: 0,
      problem: null,
      detail: null,
    };
    return {
      state,
      update(patch: Partial<PluginProgress>, force = false): void {
        Object.assign(state, patch);
        const now = Date.now();
        if (!force && state.step === lastStep && now - last < PROGRESS_MS) return;
        last = now;
        lastStep = state.step;
        deps.events.broadcast('plugins.progress', { ...state });
      },
    };
  }

  /** Moves the verified folder into place, replacing an untrusted or unrecorded folder of that version. */
  async function place(unpacked: string, id: string, version: string): Promise<void> {
    const target = path.join(driversDir, id, version);
    await mkdir(path.join(driversDir, id), { recursive: true, mode: 0o700 });
    if (await lstat(target).catch(() => null)) {
      const aside = path.join(partialDir(dataDir), `replaced-${randomUUID()}`);
      await renameRetrying(target, aside, deps.rename);
      await rm(aside, { recursive: true, force: true });
    }
    await renameRetrying(unpacked, target, deps.rename);
  }

  /** Removes versions of `id` older than `keep` (the previous one), with their records. */
  async function prune(id: string, keep: string | undefined): Promise<void> {
    if (keep === undefined) return;
    for (const record of recordsOf(id).filter((r) => compareVersions(r.version, keep) < 0)) {
      await rm(path.join(driversDir, id, record.version), { recursive: true, force: true });
      store.pluginInstalls.delete(id, record.version);
    }
  }

  /** The trust prompt's description of a version about to be installed, with what it last trusted for `id`. */
  function promptFor(
    id: string,
    name: string,
    version: string,
    source: 'registry' | 'file',
    publisher: PluginPublisher | null,
    claims: PluginClaims,
    extra: Pick<TrustPromptPlugin, 'repository' | 'license' | 'conformance' | 'archiveSha256'>,
  ): TrustPromptPlugin {
    const previous = recordsOf(id)[0] ?? null;
    return {
      id,
      name,
      version,
      update: previous !== null,
      source,
      publisher,
      claims,
      ...extra,
      previous: previous && {
        publisher: previous.publisher,
        source: previous.source,
        claims: previous.claims,
      },
    };
  }

  /** Runs `job` in the background as install `installId`, ending its progress with what happened. */
  function start(
    installId: string,
    id: string | null,
    abort: AbortController,
    job: (
      progress: ReturnType<typeof progressOf>,
      work: string,
      take: (id: string) => void,
    ) => Promise<string>,
  ): void {
    const progress = progressOf(installId);
    const work = path.join(partialDir(dataDir), installId);
    // The driver id this install holds, however it ends: a file install takes it once its manifest is read (M1).
    let owner = id;
    const take = (taken: string): void => {
      if (busy.has(taken))
        throw new InstallError<PluginInstallProblem>('busy', 'Another operation on this driver is running');
      busy.add(taken);
      owner = taken;
    };
    const done = (async () => {
      try {
        const landed = await job(progress, work, take);
        progress.update({ state: 'done', problem: null }, true);
        changed([landed]);
      } catch (error) {
        // A cancel ends it `cancelled` only when the cancel is what stopped it; any other failure is reported as it is.
        const code = (error as { code?: string; name?: string } | null)?.code;
        const stoppedByCancel =
          code === 'PROMPT_CANCELLED' ||
          (abort.signal.aborted &&
            (code === 'CANCELLED' ||
              code === 'ABORT_ERR' ||
              (error as { name?: string }).name === 'AbortError'));
        const cancelled = stoppedByCancel;
        if (!cancelled)
          deps.logger.warn('A driver install failed', { installId, problem: problemOf(error) ?? 'other' });
        progress.update(
          {
            state: cancelled ? 'cancelled' : 'failed',
            problem: cancelled ? null : problemOf(error),
            detail: cancelled ? null : failureDetail(error),
          },
          true,
        );
      } finally {
        await rm(work, { recursive: true, force: true }).catch(() => undefined);
        await rm(`${work}.suitedriver`, { force: true }).catch(() => undefined);
        installs.delete(installId);
        if (owner !== null) busy.delete(owner);
      }
    })();
    installs.set(installId, { abort, done });
  }

  /** Unpack, verify, place, record, switch: the shared end of both installs. */
  async function land(
    progress: ReturnType<typeof progressOf>,
    work: string,
    expect: Parameters<typeof verifyUnpacked>[1],
    record: (manifestSha256: string) => Omit<PluginInstallRecord, 'manifestSha256' | 'installedAt'>,
    signal: AbortSignal,
    verified?: Awaited<ReturnType<typeof verifyUnpacked>>,
  ): Promise<void> {
    const platform = deps.platform;
    if (platform === null)
      throw new InstallError<PluginInstallProblem>('notForThisPlatform', 'No driver runs on this computer');
    const unpacked = path.join(work, 'unpacked');
    const result = verified ?? (await unpackAndVerify(progress, work, expect, signal));
    progress.update({ step: 'place' }, true);
    const { driverId: id, version } = record(result.manifestSha256);
    const previous = (await trustedVersions(id))[0];
    await place(unpacked, id, version);
    deps.afterPlace?.();
    store.pluginInstalls.put({
      ...record(result.manifestSha256),
      manifestSha256: result.manifestSha256,
      installedAt: new Date().toISOString(),
    });
    await reload();
    await prune(id, previous?.version);
  }

  async function unpackAndVerify(
    progress: ReturnType<typeof progressOf>,
    work: string,
    expect: Parameters<typeof verifyUnpacked>[1],
    signal: AbortSignal,
  ) {
    progress.update({ step: 'extract' }, true);
    const unpacked = path.join(work, 'unpacked');
    await extractArchive(
      `${work}.suitedriver`,
      unpacked,
      {
        archive: 'zip',
        strip: 0,
        unpackedMax: UNPACKED_MAX,
        maxEntries: MAX_ENTRIES,
        refuseCaseCollisions: true,
      },
      {},
      signal,
    );
    signal.throwIfAborted();
    progress.update({ step: 'verify' }, true);
    return verifyUnpacked(unpacked, expect, deps.platform as DriverPlatform);
  }

  /** The version of `id` that runs now, if it is trusted and ready: an install must be above it (`notNewer`). */
  async function refuseNotNewer(id: string, version: string): Promise<void> {
    const current = (await trustedVersions(id))[0];
    if (current && compareVersions(version, current.version) <= 0)
      throw invalid(
        'notNewer',
        `${id} ${current.version} is installed; go back to an earlier version with Roll back`,
      );
  }

  return {
    installed() {
      const listed = deps.drivers.list();
      const index = deps.registry.current();
      const ids = [...new Set(store.pluginInstalls.list().map((r) => r.driverId))].sort();
      return ids.flatMap((id): InstalledPlugin[] => {
        const records = recordsOf(id);
        const running = listed.find((d) => d.external?.driverId === id);
        const record = records.find((r) => r.version === running?.external?.version) ?? records[0];
        if (!record) return [];
        // Only a version Roll back would accept: present, recorded and trusted (review of #525).
        const previous = records.find(
          (r) =>
            compareVersions(r.version, record.version) < 0 &&
            existsSync(path.join(driversDir, id, r.version)) &&
            deps.trust({ id, version: r.version, manifestSha256: r.manifestSha256 }).ok,
        );
        const listing = index?.index.plugins.find((p) => p.id === id);
        const update =
          !index || index.expired
            ? null
            : (listing?.versions
                .filter((v) => compareVersions(v.version, record.version) > 0)
                .filter((v) => v.artifacts.some((a) => a.platform === deps.platform))
                .sort(byVersionDesc)[0]?.version ?? null);
        return [
          {
            id,
            name: listing?.name ?? running?.displayName ?? id,
            version: record.version,
            previousVersion: previous?.version ?? null,
            source: record.source,
            publisher: record.publisher,
            claims: record.claims,
            archiveSha256: record.archiveSha256,
            installedAt: record.installedAt,
            status: running && !running.unavailable ? 'ready' : 'unavailable',
            unavailable: running?.unavailable
              ? { reason: running.unavailable.reason, message: running.unavailable.message.slice(0, 200) }
              : running
                ? null
                : { reason: 'untrusted', message: 'This driver isn’t loaded.' },
            update,
            conformance: listing?.versions.find((v) => v.version === record.version)?.conformance ?? null,
          },
        ];
      });
    },

    async install({ id, version, windowId }) {
      const verified = deps.registry.current();
      const listing = verified?.index.plugins.find((p) => p.id === id);
      const entry = listing?.versions.find((v) => v.version === version);
      if (!verified || !listing || !entry)
        throw suiteError('NOT_FOUND', `${id} ${version} isn’t in the driver registry`);
      const shown = (await deps.registry.index('never')).plugins
        .find((p) => p.id === id)
        ?.versions.find((v) => v.version === version);
      if (!shown) throw suiteError('UNSUPPORTED', 'This driver version isn’t installable here');
      if (!shown.installable.ok) throw suiteError('UNSUPPORTED', shown.installable.message);
      const artifact = entry.artifacts.find((a) => a.platform === deps.platform);
      if (!artifact) throw suiteError('UNSUPPORTED', 'This driver has no download for this computer');
      await refuseNotNewer(id, version);
      const taken = engineTaken(id, entry.claims);
      if (taken) throw suiteError('UNSUPPORTED', taken, { data: { reason: 'engineTaken' } });
      refusePublisherChange(id, listing.publisher.githubId);
      installSlot();
      claim(id);
      try {
        const publisher = {
          name: listing.publisher.name,
          github: listing.publisher.github,
          url: `https://github.com/${listing.publisher.github}`,
        };
        const plugin = promptFor(id, listing.name, version, 'registry', publisher, entry.claims, {
          repository: listing.repository,
          license: listing.license,
          conformance: entry.conformance,
          archiveSha256: artifact.sha256,
        });
        await askTrust(
          { store, main: deps.main, ...(deps.osPlatform ? { platform: deps.osPlatform } : {}) },
          { hash: trustHash(id, `gh:${listing.publisher.githubId}`, entry.claims), plugin, windowId },
        );
      } catch (error) {
        busy.delete(id);
        throw error;
      }
      const installId = randomUUID();
      const abort = new AbortController();
      start(installId, id, abort, async (progress, work) => {
        await mkdir(partialDir(dataDir), { recursive: true, mode: 0o700 });
        progress.update({ id, version, step: 'download', total: artifact.size }, true);
        const origin = deps.artifactOrigin ? new URL(deps.artifactOrigin) : null;
        await downloadVerified(
          {
            url: artifact.url,
            hosts: [
              ...RELEASE_HOSTS,
              ...(origin ? [{ host: origin.hostname, port: Number(origin.port || 443) }] : []),
            ],
            size: artifact.size,
            sha256: artifact.sha256,
            label: `${id} ${version}`,
          },
          `${work}.suitedriver`,
          {
            gate: deps.gate,
            signal: abort.signal,
            onProgress: (received) => progress.update({ received }),
            purpose: { applet: 'database', reason: 'plugin', source: { kind: 'download', jobId: installId } },
            // Only this install's own rules admit a hop: GitHub's redirect to its asset store, nothing else.
            fetchOptions: { ownRulesOnly: true },
          },
        );
        await land(
          progress,
          work,
          { id, version, manifestSha256: entry.manifestSha256, claims: entry.claims },
          () => ({
            driverId: id,
            version,
            archiveSha256: artifact.sha256,
            source: 'registry',
            keyId: verified.keyId,
            publisher: {
              name: listing.publisher.name,
              github: listing.publisher.github,
              url: `https://github.com/${listing.publisher.github}`,
            },
            publisherGithubId: listing.publisher.githubId,
            claims: entry.claims,
          }),
          abort.signal,
        );
        return id;
      });
      return { installId };
    },

    async installFile({ path: input, windowId }) {
      const file = await deps.pathGrants.require(input, 'plugin');
      if ((await stat(file)).size > PACKED_MAX)
        throw invalid('tooLarge', 'A .suitedriver file is at most 256 MiB');
      installSlot();
      const installId = randomUUID();
      const abort = new AbortController();
      start(installId, null, abort, async (progress, work, take) => {
        await mkdir(partialDir(dataDir), { recursive: true, mode: 0o700 });
        // A copy, hashed as it is written: later changes to the original can't matter.
        progress.update({ step: 'copy' }, true);
        const hash = createHash('sha256');
        let size = 0;
        await pipeline(
          createReadStream(file),
          new Transform({
            transform(chunk: Buffer, _encoding, done) {
              size += chunk.length;
              if (size > PACKED_MAX)
                return done(
                  new InstallError<PluginInstallProblem>('sizeMismatch', 'The file grew past 256 MiB'),
                );
              hash.update(chunk);
              done(null, chunk);
            },
          }),
          createWriteStream(`${work}.suitedriver`, { flags: 'wx', mode: 0o600 }),
          { signal: abort.signal },
        );
        const archiveSha256 = hash.digest('hex');
        const result = await unpackAndVerify(progress, work, {}, abort.signal);
        const { manifest } = result;
        const id = manifest.id;
        take(id);
        progress.update({ id, version: manifest.version });
        const claims = claimsOf(manifest);
        // The registry's, when its cached list names this exact artifact and manifest.
        const verified = deps.registry.current();
        const listing = verified?.index.plugins.find((p) => p.id === id);
        const entry = listing?.versions.find(
          (v) =>
            v.version === manifest.version &&
            v.manifestSha256 === result.manifestSha256 &&
            v.artifacts.some((a) => a.platform === deps.platform && a.sha256 === archiveSha256),
        );
        const fromRegistry = verified && listing && entry ? { verified, listing, entry } : null;
        if (fromRegistry) refusePublisherChange(id, fromRegistry.listing.publisher.githubId);
        const verdict = deps.trust({ id, version: manifest.version, manifestSha256: result.manifestSha256 });
        if (!verdict.ok && verdict.reason === 'revoked')
          throw new InstallError<PluginInstallProblem>('revoked', verdict.message);
        if (
          verified?.index.revoked.some(
            (r) => r.id === id && (r.versions === '*' || r.versions.includes(manifest.version)),
          )
        )
          throw new InstallError<PluginInstallProblem>('revoked', 'The registry revoked this driver version');
        if (engineTaken(id, claims))
          throw new InstallError<PluginInstallProblem>(
            'engineTaken',
            'Another driver already serves one of its engines',
          );
        await refuseNotNewer(id, manifest.version).catch(() => {
          throw new InstallError<PluginInstallProblem>(
            'incompatible',
            'This version is at or below the installed one',
          );
        });
        progress.update({ step: 'trust' }, true);
        const publisher = fromRegistry
          ? {
              name: fromRegistry.listing.publisher.name,
              github: fromRegistry.listing.publisher.github,
              url: `https://github.com/${fromRegistry.listing.publisher.github}`,
            }
          : null;
        await askTrust(
          { store, main: deps.main, ...(deps.osPlatform ? { platform: deps.osPlatform } : {}) },
          {
            hash: trustHash(
              id,
              fromRegistry ? `gh:${fromRegistry.listing.publisher.githubId}` : `file:${archiveSha256}`,
              claims,
            ),
            plugin: promptFor(
              id,
              manifest.name,
              manifest.version,
              fromRegistry ? 'registry' : 'file',
              publisher,
              claims,
              {
                repository: fromRegistry?.listing.repository ?? null,
                license: fromRegistry?.listing.license ?? null,
                conformance: fromRegistry?.entry.conformance ?? null,
                archiveSha256,
              },
            ),
            windowId,
            signal: abort.signal,
          },
        );
        await land(
          progress,
          work,
          {},
          () => ({
            driverId: id,
            version: manifest.version,
            archiveSha256,
            source: fromRegistry ? 'registry' : 'file',
            keyId: fromRegistry?.verified.keyId ?? null,
            publisher,
            publisherGithubId: fromRegistry?.listing.publisher.githubId ?? null,
            claims,
          }),
          abort.signal,
          result,
        );
        return id;
      });
      return { installId };
    },

    cancelInstall(installId) {
      installs.get(installId)?.abort.abort();
    },

    async rollback(id) {
      const versions = await trustedVersions(id);
      const [current, previous] = versions;
      if (!current || !previous) throw invalid('noPrevious', `${id} has no previous version to go back to`);
      claim(id);
      try {
        deps.drivers.setExternal(deps.external.descriptors.filter((d) => d.info.external?.driverId !== id));
        await deps.external.stopDriver(id);
        const aside = path.join(partialDir(dataDir), `rollback-${randomUUID()}`);
        await mkdir(partialDir(dataDir), { recursive: true, mode: 0o700 });
        await renameRetrying(path.join(driversDir, id, current.version), aside, deps.rename);
        await rm(aside, { recursive: true, force: true });
        store.pluginInstalls.delete(id, current.version);
      } finally {
        await reload();
        busy.delete(id);
      }
      changed([id]);
    },

    async uninstall(id) {
      const present = await lstat(path.join(driversDir, id)).catch(() => null);
      if (!present && recordsOf(id).length === 0) throw suiteError('NOT_FOUND', `${id} isn’t installed`);
      claim(id);
      try {
        // Nothing can respawn its host now: connections to its engines fail until it is installed again.
        deps.drivers.setExternal(deps.external.descriptors.filter((d) => d.info.external?.driverId !== id));
        await deps.external.stopDriver(id);
        if (present) {
          await mkdir(partialDir(dataDir), { recursive: true, mode: 0o700 });
          const aside = path.join(partialDir(dataDir), `uninstall-${randomUUID()}`);
          try {
            await renameRetrying(path.join(driversDir, id), aside, deps.rename);
          } catch {
            throw suiteError('IO_ERROR', 'A file of the driver is in use, so it wasn’t removed; try again');
          }
          await rm(aside, { recursive: true, force: true });
        }
        store.pluginInstalls.deleteDriver(id);
      } finally {
        await reload();
        busy.delete(id);
      }
      changed([id]);
    },

    async refresh() {
      const before = JSON.stringify(deps.drivers.list().filter((d) => d.external));
      await reload();
      const after = deps.drivers.list().filter((d) => d.external);
      if (JSON.stringify(after) !== before) changed([...new Set(after.map((d) => d.external!.driverId))]);
    },

    async idle() {
      await Promise.all([...installs.values()].map((install) => install.done));
    },
  };
}

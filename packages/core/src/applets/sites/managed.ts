import { randomBytes } from 'node:crypto';

import {
  suiteError,
  type ManagedProgress,
  type ManagedRuntime,
  type ManagedRuntimeKind,
  type Site,
} from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import { runtimeClaimed } from '#core/runtimes';
import { compareVersions, nodeSatisfies, phpSatisfies } from '#core/runtimes/constraints';
import {
  entryFor,
  folderBytes,
  InstallError,
  installedRuntimes,
  installManaged,
  MANIFEST,
  removeRuntime,
  type InstalledRuntime,
  type InstallProgress,
  type ManifestEntry,
} from '#core/runtimes/managed';
import type { EventBus, Logger } from '#core/services';
import { nodeCheck, phpCheck } from './checks';
import type { SiteFacts } from './detect';
import { sitesError } from './view';

// sites.managed.* (local sites Phase 3 plan §3.1.3, SITES-15): the pinned manifest's builds for this OS and CPU, joined
// with what is installed under <dataDir>/runtimes/. The renderer names a kind and a version, never a URL: the entry
// comes from the manifest, and PR 2's installer checks its size and SHA-256 before anything is unpacked or run.
// Installing changes nothing outside the data folder, so it asks no approval here; the UI shows the size, host and
// licence first. At most two installs run at once, each reported as sites.managed.progress at most four times a
// second (and at every new step). An install that lands, or a runtime removed, makes detection read the runtimes
// again. Half-finished installs from an earlier run are removed at core start (start.ts).

const MAX_RUNNING = 2;
const PROGRESS_MS = 250;
/** Kinds whose line is major.minor ('8.4'); the rest go by major ('24', '18'). */
const MINOR_LINES: ReadonlySet<ManagedRuntimeKind> = new Set(['php', 'mysql', 'mariadb']);

export interface ManagedDeps {
  dataDir: string;
  gate: EgressGate;
  events: Pick<EventBus, 'broadcast'>;
  logger: Logger;
  platform: NodeJS.Platform;
  arch: string;
  /** Whether something running (a site's process; WP 13.17's native services) uses a file inside this folder. */
  inUse(dir: string): Promise<boolean>;
  /** An install landed, or a runtime went: detection reads the runtimes again. */
  changed(): void;
  manifest?: readonly ManifestEntry[];
  install?: typeof installManaged;
  now?: () => number;
}

export interface ManagedService {
  list(): Promise<ManagedRuntime[]>;
  install(kind: ManagedRuntimeKind, version: string): Promise<{ installId: string }>;
  cancel(installId: string): void;
  remove(kind: ManagedRuntimeKind, version: string): Promise<void>;
  /** The health ladder's pick: the newest build here whose version `accepts` takes, not installed yet. */
  installable(kind: ManagedRuntimeKind, accepts: (version: string) => boolean): Promise<string | null>;
}

interface Running {
  kind: ManagedRuntimeKind;
  version: string;
  controller: AbortController;
}

/** A version's line: major.minor for PHP, MySQL and MariaDB ('8.4'), major for the rest ('24', '18'). */
export const lineOf = (kind: ManagedRuntimeKind, version: string): string =>
  version
    .split('.')
    .slice(0, MINOR_LINES.has(kind) ? 2 : 1)
    .join('.');

export function createManagedService(deps: ManagedDeps): ManagedService {
  const manifest = deps.manifest ?? MANIFEST;
  const install = deps.install ?? installManaged;
  const now = deps.now ?? Date.now;
  const { dataDir, events, logger, platform, arch } = deps;
  const running = new Map<string, Running>();
  /** Each installed runtime's disk use, walked once until the next install or removal. */
  const disk = new Map<string, Promise<number>>();

  const here = (): ManifestEntry[] =>
    manifest.filter((entry) => entry.os === platform && entry.arch === arch);
  const same = (a: { kind: string; version: string }, b: { kind: string; version: string }) =>
    a.kind === b.kind && a.version === b.version;
  /** What `sites` runs from the folder, or a run claimed in shared runtimes (a `code` run's PHP). */
  const inUse = async (dir: string): Promise<boolean> => runtimeClaimed(dir) || (await deps.inUse(dir));
  const diskOf = (dir: string): Promise<number> => {
    let found = disk.get(dir);
    if (!found) {
      found = folderBytes(dir);
      disk.set(dir, found);
    }
    return found;
  };

  async function row(
    entry: Pick<ManifestEntry, 'kind' | 'version' | 'line' | 'size' | 'url' | 'licence'>,
    runtime: InstalledRuntime | null,
    installed: readonly InstalledRuntime[],
  ): Promise<ManagedRuntime> {
    const newer =
      runtime === null
        ? []
        : here()
            .filter(
              (other) =>
                other.kind === entry.kind &&
                other.line === entry.line &&
                compareVersions(other.version, entry.version) > 0 &&
                !installed.some((have) => same(have, other)),
            )
            .sort((a, b) => compareVersions(b.version, a.version));
    return {
      kind: entry.kind,
      version: entry.version,
      line: entry.line,
      size: entry.size,
      diskBytes: runtime === null ? null : await diskOf(runtime.path),
      state:
        runtime !== null
          ? 'installed'
          : [...running.values()].some((install) => same(install, entry))
            ? 'installing'
            : 'available',
      update: newer[0]?.version ?? null,
      inUse: runtime === null ? false : await inUse(runtime.path),
      host: new URL(entry.url).hostname,
      licence: entry.licence,
    };
  }

  async function run(entry: ManifestEntry, installId: string, controller: AbortController): Promise<void> {
    const send = (patch: Pick<ManagedProgress, 'step' | 'state' | 'received'> & Partial<ManagedProgress>) =>
      events.broadcast('sites.managed.progress', {
        installId,
        kind: entry.kind,
        version: entry.version,
        total: entry.size,
        problem: null,
        detail: null,
        ...patch,
      });
    let step: InstallProgress['step'] = 'download';
    let sentAt = -Infinity;
    const onProgress = (progress: InstallProgress) => {
      const at = now();
      if (progress.step === step && at - sentAt < PROGRESS_MS) return;
      [step, sentAt] = [progress.step, at];
      send({ step, state: 'running', received: progress.received });
    };
    try {
      await install(entry, {
        gate: deps.gate,
        dataDir,
        installId,
        signal: controller.signal,
        platform,
        onProgress,
      });
      disk.clear();
      deps.changed();
      send({ step: 'probe', state: 'done', received: entry.size });
    } catch (error) {
      if (controller.signal.aborted) {
        send({ step, state: 'cancelled', received: 0 });
        return;
      }
      const failure = error instanceof InstallError ? error : null;
      const problem = failure?.problem ?? 'probeFailed';
      logger.warn('A managed runtime install failed', { kind: entry.kind, version: entry.version, problem });
      send({ step, state: 'failed', received: 0, problem, detail: failure?.detail?.slice(0, 256) ?? null });
    } finally {
      running.delete(installId);
    }
  }

  return {
    async list() {
      const installed = await installedRuntimes(dataDir);
      const listed = here();
      const rows: ManagedRuntime[] = [];
      for (const entry of listed)
        rows.push(await row(entry, installed.find((have) => same(have, entry)) ?? null, installed));
      // A runtime a newer manifest no longer lists stays listed, so it can be removed. Its download size is unknown.
      for (const runtime of installed) {
        if (listed.some((entry) => same(entry, runtime))) continue;
        const like = manifest.filter((entry) => entry.kind === runtime.kind).at(-1);
        if (like === undefined) continue;
        const line = lineOf(runtime.kind, runtime.version);
        rows.push(await row({ ...like, version: runtime.version, line, size: 0 }, runtime, installed));
      }
      return rows;
    },

    async install(kind, version) {
      const entry = entryFor(manifest, kind, version, platform, arch);
      if (entry === null)
        throw sitesError(
          'INVALID_INPUT',
          `There is no ${kind} ${version} build for this computer`,
          'notAvailableHere',
        );
      if ([...running.values()].some((other) => same(other, entry)))
        throw suiteError('INVALID_INPUT', `${kind} ${version} is being installed already`);
      if (running.size >= MAX_RUNNING)
        throw suiteError('INVALID_INPUT', 'Two runtimes are being installed already', {
          hint: 'Wait for one to finish.',
        });
      const installId = `install-${randomBytes(8).toString('hex')}`;
      const controller = new AbortController();
      // Held before the read below, so a second call can't slip past these checks meanwhile.
      running.set(installId, { kind, version, controller });
      if ((await installedRuntimes(dataDir)).some((have) => same(have, entry))) {
        running.delete(installId);
        throw suiteError('INVALID_INPUT', `${kind} ${version} is installed already`);
      }
      void run(entry, installId, controller);
      return { installId };
    },

    cancel(installId) {
      const install = running.get(installId);
      if (!install) throw suiteError('NOT_FOUND', `No install ${installId} is running`);
      install.controller.abort();
    },

    async remove(kind, version) {
      const runtime = (await installedRuntimes(dataDir)).find((have) => same(have, { kind, version }));
      if (!runtime) throw suiteError('NOT_FOUND', `${kind} ${version} isn’t installed`);
      if (await inUse(runtime.path))
        throw sitesError(
          'INVALID_INPUT',
          `${kind} ${version} is in use`,
          'runtimeInUse',
          'Stop the sites, services or code runs that use it first.',
        );
      try {
        await removeRuntime(dataDir, kind, version);
      } catch {
        // An fs error's message holds the folder's path.
        throw suiteError('IO_ERROR', `${kind} ${version} couldn’t be removed`, {
          hint: 'Close what uses it, then try again.',
        });
      } finally {
        disk.delete(runtime.path);
      }
      deps.changed();
    },

    async installable(kind, accepts) {
      const installed = await installedRuntimes(dataDir);
      // An installed build that serves the site is the answer already (review of #331).
      if (installed.some((have) => have.kind === kind && accepts(have.version))) return null;
      const picks = here()
        .filter(
          (entry) =>
            entry.kind === kind && accepts(entry.version) && !installed.some((have) => same(have, entry)),
        )
        .sort((a, b) => compareVersions(b.version, a.version));
      return picks[0]?.version ?? null;
    },
  };
}

/**
 * sites.fixCheck's installPhp and installNode (review of #331): only while the site's own rung offers that very action,
 * and only the version that rung names. A rung that offers nothing is refused before anything downloads.
 */
export async function installFromRung(
  action: 'installPhp' | 'installNode',
  site: Site,
  facts: SiteFacts,
  managed: Pick<ManagedService, 'installable' | 'install'>,
): Promise<{ process: null; installId: string }> {
  const php = action === 'installPhp';
  const version = php
    ? await managed.installable('php', (v) => phpSatisfies(v, facts.phpConstraint))
    : await managed.installable('node', (v) => nodeSatisfies(v, facts.nodeConstraint));
  const rung = php ? phpCheck(site, facts, version) : nodeCheck(site, facts, version);
  const offered = rung.values['install'];
  if (rung.action !== action || typeof offered !== 'string') {
    if (version === null)
      throw sitesError('INVALID_INPUT', `No build for this computer serves ${site.name}`, 'notAvailableHere');
    throw suiteError(
      'INVALID_INPUT',
      `${site.name}’s health check offers no ${php ? 'PHP' : 'Node.js'} to install`,
    );
  }
  return { process: null, ...(await managed.install(php ? 'php' : 'node', offered)) };
}

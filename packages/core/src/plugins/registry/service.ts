import {
  suiteError,
  type PluginIndex,
  type PluginListing,
  type PluginVersionListing,
  type RegistryProblem,
} from '@suite/contracts';
import type { EgressGate } from '@suite/egress';
import { protocolCompatible, type DriverPlatform } from '@suite/driver-api/protocol';

import { compareVersions } from '#core/runtimes/constraints';
import type { Logger } from '#core/services';
import type { AppStore } from '#core/store/types';
import { fetchRegistry } from './fetch';
import type { RegistryKey } from './keys';
import { parseIndex, type RegistryIndex, type RegistryPlugin } from './schema';
import { openSignedRegistry, RegistryError } from './signature';

// The driver registry (WP 5.2 §3.1–§3.2): the signed list, fetched only when `plugins.index` asks with `stale` or
// `always`, and cached with its high-water mark. The cached row is verified whenever it's read: a `retired` key still
// verifies it, and a key that is now `revoked` or unknown drops it, mark and all, so a stolen key can't freeze every
// later honest list out (approval change 2). A row that fails for any other reason isn't shown, but its sequence stays
// the mark (Review of #506, 3). The mark ignores the URL, so a mirror can't replay an older list. A list that is
// refused never replaces the cache.

/** Where the signed list lives (Q1); `plugins.registryUrl` may name a mirror. */
export const DEFAULT_REGISTRY_URL =
  'https://raw.githubusercontent.com/robfrancken/suite-driver-registry/main/registry.json';
/** How old a cached list may be before `stale` fetches again. */
export const STALE_MS = 10 * 60 * 1000;
/** PluginIndexSchema's bounds. */
const MAX_MESSAGE = 200;
const MAX_SOURCE = 253;

export interface VerifiedIndex {
  index: RegistryIndex;
  indexText: string;
  keyId: string;
  url: string;
  fetchedAt: string;
  expired: boolean;
}

export interface RegistryService {
  index(refresh: 'never' | 'stale' | 'always', signal?: AbortSignal): Promise<PluginIndex>;
  /** The cached list, verified, expired or not (for revocations and provenance); null when there is none. */
  current(): VerifiedIndex | null;
}

export interface RegistryServiceDeps {
  store: Pick<AppStore, 'pluginRegistryCache' | 'settings'>;
  gate: EgressGate;
  keys: readonly RegistryKey[];
  appVersion: string;
  /** This computer's platform, for each version's archive; null when no driver can ship for it. */
  platform: DriverPlatform | null;
  now: () => Date;
  logger: Logger;
  /** Tests only: a loopback origin standing in for https://github.com in artifact URLs. */
  artifactOrigin?: string;
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

/** Whether dotted `a` is above dotted `b`. */
const above = (a: string, b: string): boolean => compareVersions(a, b) > 0;

export function createRegistryService(deps: RegistryServiceDeps): RegistryService {
  const { store, keys, logger } = deps;
  /** The cached row, verified; `mark` is the sequence and text no new list may go below, verified or not. */
  const readCache = (): { verified: VerifiedIndex | null; mark: Mark | null } => {
    const row = store.pluginRegistryCache.get();
    if (!row) return { verified: null, mark: null };
    try {
      const { keyId, indexText } = openSignedRegistry(row.registryBytes, keys, { cached: true });
      const index = parseIndex(indexText, { now: new Date(row.fetchedAt), ...artifactOrigin() });
      const expired = Date.parse(index.expiresAt) <= deps.now().getTime();
      const verified = { index, indexText, keyId, url: row.url, fetchedAt: row.fetchedAt, expired };
      return { verified, mark: { sequence: index.sequence, indexText } };
    } catch (error) {
      const reason = error instanceof RegistryError ? error.reason : 'invalid';
      if (reason === 'keyRevoked' || reason === 'unknownKey') {
        // A key a release withdrew, or one it no longer knows: drop the row with its high-water mark.
        logger.warn('The cached driver registry list was dropped', { reason });
        store.pluginRegistryCache.clear();
        return { verified: null, mark: null };
      }
      logger.warn('The cached driver registry list no longer verifies; its number stays the floor', {
        reason,
      });
      return {
        verified: null,
        mark: { sequence: row.sequence, indexText: storedIndexText(row.registryBytes) },
      };
    }
  };

  const current = (): VerifiedIndex | null => readCache().verified;

  const artifactOrigin = () =>
    deps.artifactOrigin === undefined ? {} : { artifactOrigin: deps.artifactOrigin };

  /** Fetches, verifies and caches a new list; RegistryError when it's refused (the cache is then unchanged). */
  const refresh = async (url: string, mark: Mark | null, signal: AbortSignal): Promise<VerifiedIndex> => {
    const now = deps.now();
    const bytes = await fetchRegistry(url, { gate: deps.gate, signal });
    const { keyId, indexText } = openSignedRegistry(bytes, keys, { cached: false });
    const index = parseIndex(indexText, { now, ...artifactOrigin() });
    if (mark && index.sequence < mark.sequence)
      throw new RegistryError('rolledBack', 'The driver registry sent a list older than one already seen.');
    if (mark && index.sequence === mark.sequence && indexText !== mark.indexText)
      throw new RegistryError(
        'rolledBack',
        'The driver registry sent a different list under a number already seen.',
      );
    if (Date.parse(index.expiresAt) <= now.getTime())
      throw new RegistryError('expired', 'The driver registry’s list has expired.');
    if (index.minAppVersion !== null && above(index.minAppVersion, deps.appVersion))
      throw new RegistryError('appTooOld', 'The driver registry needs a newer version of this app.');
    const fetchedAt = now.toISOString();
    store.pluginRegistryCache.put({ url, registryBytes: bytes, keyId, sequence: index.sequence, fetchedAt });
    return { index, indexText, keyId, url, fetchedAt, expired: false };
  };

  const answer = (
    verified: VerifiedIndex | null,
    state: PluginIndex['state'],
    url: string,
    problem: { reason: RegistryProblem; message: string } | null,
  ): PluginIndex => ({
    state: verified === null ? 'none' : state,
    source: hostOf(verified?.url ?? url).slice(0, MAX_SOURCE),
    fetchedAt: verified?.fetchedAt ?? null,
    expiresAt: verified?.index.expiresAt ?? null,
    problem: problem && { reason: problem.reason, message: problem.message.slice(0, MAX_MESSAGE) },
    plugins:
      verified === null ? [] : verified.index.plugins.map((plugin) => listingOf(plugin, verified, deps)),
  });

  const index = async (
    refreshMode: 'never' | 'stale' | 'always',
    signal: AbortSignal,
  ): Promise<PluginIndex> => {
    const url = store.settings.get()['plugins.registryUrl'] || DEFAULT_REGISTRY_URL;
    if (keys.length === 0)
      return answer(null, 'none', url, {
        reason: 'notSetUp',
        message: 'The driver registry isn’t set up yet.',
      });
    const { verified: cached, mark } = readCache();
    const stale = cached === null || deps.now().getTime() - Date.parse(cached.fetchedAt) >= STALE_MS;
    if (refreshMode === 'never' || (refreshMode === 'stale' && !stale))
      return answer(cached, 'cached', url, null);
    try {
      return answer(await refresh(url, mark, signal), 'fresh', url, null);
    } catch (error) {
      if (!(error instanceof RegistryError)) throw error;
      logger.warn('The driver registry list was refused', { reason: error.reason });
      return answer(cached, 'cached', url, { reason: error.reason, message: error.message });
    }
  };

  // One fetch at a time: a later ask joins it. The fetch has its own signal, aborted only once every caller waiting
  // for it has cancelled; a caller that cancels stops waiting (Review of #506, 4).
  let flight: { answer: Promise<PluginIndex>; controller: AbortController; waiting: number } | null = null;

  const join = (refreshMode: 'stale' | 'always', signal: AbortSignal): Promise<PluginIndex> => {
    if (signal.aborted) return Promise.reject(cancelled());
    if (flight === null) {
      const controller = new AbortController();
      const started = {
        controller,
        waiting: 0,
        answer: index(refreshMode, controller.signal).finally(() => {
          if (flight === started) flight = null;
        }),
      };
      flight = started;
    }
    const joined = flight;
    joined.waiting++;
    return new Promise<PluginIndex>((resolve, reject) => {
      const leave = () => {
        joined.waiting--;
        if (joined.waiting === 0) {
          joined.controller.abort();
          if (flight === joined) flight = null;
        }
        reject(cancelled());
      };
      signal.addEventListener('abort', leave, { once: true });
      joined.answer.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
    });
  };

  return {
    current,
    index(refreshMode, signal = new AbortController().signal) {
      return refreshMode === 'never' ? index('never', signal) : join(refreshMode, signal);
    },
  };
}

const cancelled = () => suiteError('CANCELLED', 'The driver registry fetch was cancelled.');

/** The sequence and index text no new list may go below. */
interface Mark {
  sequence: number;
  /** The row's index text as stored, unverified: only compared with a new list's; null when it can't be read. */
  indexText: string | null;
}

/** A stored registry.json's index text, without verifying it; null when it isn't one. */
function storedIndexText(bytes: Uint8Array): string | null {
  try {
    const outer: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
    const text = (outer as { index?: unknown } | null)?.index;
    return typeof text === 'string' ? text : null;
  } catch {
    return null;
  }
}

/** A listed driver as the Drivers page shows it, its versions newest first, each saying whether it can install here. */
function listingOf(
  plugin: RegistryPlugin,
  verified: VerifiedIndex,
  deps: RegistryServiceDeps,
): PluginListing {
  const revoked = verified.index.revoked.filter((entry) => entry.id === plugin.id);
  const revocationOf = (version: string) =>
    revoked.find((entry) => entry.versions === '*' || entry.versions.includes(version));
  const versions = [...plugin.versions].sort((a, b) => compareVersions(b.version, a.version));
  return {
    id: plugin.id,
    kind: 'driver',
    name: plugin.name,
    description: plugin.description ?? null,
    publisher: {
      name: plugin.publisher.name,
      github: plugin.publisher.github,
      url: `https://github.com/${plugin.publisher.github}`,
    },
    license: plugin.license,
    repository: plugin.repository,
    versions: versions.map((version): PluginVersionListing => {
      const artifact =
        deps.platform === null ? undefined : version.artifacts.find((a) => a.platform === deps.platform);
      const revocation = revocationOf(version.version);
      const no = (
        reason: Extract<PluginVersionListing['installable'], { ok: false }>['reason'],
        message: string,
      ) => ({ ok: false, reason, message: message.slice(0, 200) }) as const;
      const installable: PluginVersionListing['installable'] = verified.expired
        ? no('expired', 'The driver registry’s list has expired: refresh it to install.')
        : revocation
          ? no('revoked', revocation.reason)
          : !artifact
            ? no('platform', 'There is no build of this version for this computer.')
            : !protocolCompatible(version.protocol)
              ? no('protocol', `It speaks driver protocol ${version.protocol}, which this version doesn’t.`)
              : version.minAppVersion !== null && above(version.minAppVersion, deps.appVersion)
                ? no('appTooOld', `It needs version ${version.minAppVersion} or later of this app.`)
                : { ok: true };
      return {
        version: version.version,
        protocol: version.protocol,
        publishedAt: version.publishedAt,
        platforms: version.artifacts.map((a) => a.platform),
        claims: version.claims,
        conformance: version.conformance,
        archive: artifact ? { size: artifact.size, sha256: artifact.sha256 } : null,
        installable,
      };
    }),
  };
}

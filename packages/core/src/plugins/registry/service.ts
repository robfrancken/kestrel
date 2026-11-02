import type { PluginIndex, PluginListing, PluginVersionListing, RegistryProblem } from '@suite/contracts';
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
// later honest list out (approval change 2). The mark ignores the URL, so a mirror can't replay an older list. A list
// that is refused never replaces the cache.

/** Where the signed list lives (Q1); `plugins.registryUrl` may name a mirror. */
export const DEFAULT_REGISTRY_URL =
  'https://raw.githubusercontent.com/robfrancken/suite-driver-registry/main/registry.json';
/** How old a cached list may be before `stale` fetches again. */
export const STALE_MS = 10 * 60 * 1000;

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
  let inFlight: Promise<PluginIndex> | null = null;

  const current = (): VerifiedIndex | null => {
    const row = store.pluginRegistryCache.get();
    if (!row) return null;
    try {
      const { keyId, indexText } = openSignedRegistry(row.registryBytes, keys, { cached: true });
      const index = parseIndex(indexText, { now: new Date(row.fetchedAt), ...artifactOrigin() });
      const expired = Date.parse(index.expiresAt) <= deps.now().getTime();
      return { index, indexText, keyId, url: row.url, fetchedAt: row.fetchedAt, expired };
    } catch (error) {
      // A key revoked by a release, an unknown one, or a row that no longer verifies: drop it with its high-water mark.
      const reason = error instanceof RegistryError ? error.reason : 'invalid';
      logger.warn('The cached driver registry list was dropped', { reason });
      store.pluginRegistryCache.clear();
      return null;
    }
  };

  const artifactOrigin = () =>
    deps.artifactOrigin === undefined ? {} : { artifactOrigin: deps.artifactOrigin };

  /** Fetches, verifies and caches a new list; RegistryError when it's refused (the cache is then unchanged). */
  const refresh = async (
    url: string,
    cached: VerifiedIndex | null,
    signal: AbortSignal,
  ): Promise<VerifiedIndex> => {
    const now = deps.now();
    const bytes = await fetchRegistry(url, { gate: deps.gate, signal });
    const { keyId, indexText } = openSignedRegistry(bytes, keys, { cached: false });
    const index = parseIndex(indexText, { now, ...artifactOrigin() });
    if (cached && index.sequence < cached.index.sequence)
      throw new RegistryError('rolledBack', 'The driver registry sent a list older than one already seen.');
    if (cached && index.sequence === cached.index.sequence && indexText !== cached.indexText)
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
    source: hostOf(verified?.url ?? url),
    fetchedAt: verified?.fetchedAt ?? null,
    expiresAt: verified?.index.expiresAt ?? null,
    problem,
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
    const cached = current();
    const stale = cached === null || deps.now().getTime() - Date.parse(cached.fetchedAt) >= STALE_MS;
    if (refreshMode === 'never' || (refreshMode === 'stale' && !stale))
      return answer(cached, 'cached', url, null);
    try {
      return answer(await refresh(url, cached, signal), 'fresh', url, null);
    } catch (error) {
      if (!(error instanceof RegistryError)) throw error;
      logger.warn('The driver registry list was refused', { reason: error.reason });
      return answer(cached, 'cached', url, { reason: error.reason, message: error.message });
    }
  };

  return {
    current,
    index(refreshMode, signal = new AbortController().signal) {
      if (refreshMode === 'never') return index('never', signal);
      // One fetch at a time: a second ask waits for the first.
      inFlight ??= index(refreshMode, signal).finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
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

import { createHash } from 'node:crypto';

import type { PluginClaims } from '@suite/contracts';
import type { DriverManifest } from '@suite/driver-api/protocol';

import { canonicalJson } from '#core/util/canonical';

// What a driver claims (WP 5.2 plan §3.6): its engines, the links and files it opens, and what it reads from the
// server. The trust prompt asks again whenever any of it, the publisher or the source changes, so the approval's hash
// covers them all, in a canonical order: the same claims listed in another order are the same claims.

const sorted = (items: Iterable<string>): string[] => [...new Set(items)].sort();

/** The claims as one canonical value: engines by id, every list sorted. */
export function canonicalClaims(claims: PluginClaims): PluginClaims {
  return {
    engines: [...claims.engines]
      .map(({ engine, displayName }) => ({ engine, displayName }))
      .sort((a, b) => (a.engine < b.engine ? -1 : a.engine > b.engine ? 1 : 0)),
    urlSchemes: sorted(claims.urlSchemes),
    fileExtensions: sorted(claims.fileExtensions),
    features: sorted(claims.features) as PluginClaims['features'],
  };
}

/** What a manifest claims, across its engines. */
export function claimsOf(manifest: DriverManifest): PluginClaims {
  return canonicalClaims({
    engines: manifest.engines.map(({ info }) => ({ engine: info.engine, displayName: info.displayName })),
    urlSchemes: manifest.engines.flatMap(({ info }) => info.urlSchemes),
    fileExtensions: manifest.engines.flatMap(({ info }) => info.fileExtensions),
    features: manifest.engines.flatMap(({ info }) => info.capabilities.features ?? []),
  });
}

/** Whether two sets of claims are the same, in any order. */
export const sameClaims = (a: PluginClaims, b: PluginClaims): boolean =>
  canonicalJson(canonicalClaims(a)) === canonicalJson(canonicalClaims(b));

/**
 * The trust prompt's approval hash: the driver, who published it (`gh:<githubId>` from the registry, `file:<archive
 * SHA-256>` for a file, so each different file asks) and what it claims.
 */
export const trustHash = (id: string, publisherKey: string, claims: PluginClaims): string =>
  createHash('sha256')
    .update(canonicalJson(['plugin', id, publisherKey, canonicalClaims(claims)]))
    .digest('hex');

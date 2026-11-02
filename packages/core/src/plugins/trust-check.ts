import type { PluginInstalls } from '#core/store/types';
import { vouches, type RegistryKey, type RegistryService } from './registry';

// Which installed driver versions may run (WP 5.2 plan §3.4): only one with an install record for its id, version and
// manifest bytes, so a folder copied in by hand never runs; not revoked by the cached list; and, from the registry,
// recorded under a key this release still vouches for (a retired key does; a revoked or unknown one doesn't).

export type TrustVerdict = { ok: true } | { ok: false; reason: 'untrusted' | 'revoked'; message: string };

export interface TrustCandidate {
  id: string;
  version: string;
  manifestSha256: string;
}

const HAND_COPIED =
  'This driver was copied in by hand, not installed through Drivers. Install it from Drivers or a .suitedriver file.';
const KEY_GONE =
  'The registry key this driver was installed under is no longer trusted. Install it again from Drivers.';

export function trustOf(deps: {
  records: Pick<PluginInstalls, 'get'>;
  registry: Pick<RegistryService, 'current'>;
  keys: readonly RegistryKey[];
}): (candidate: TrustCandidate) => TrustVerdict {
  return ({ id, version, manifestSha256 }) => {
    const record = deps.records.get(id, version);
    if (!record || record.manifestSha256 !== manifestSha256)
      return { ok: false, reason: 'untrusted', message: HAND_COPIED };
    const revoked = deps.registry
      .current()
      ?.index.revoked.find((r) => r.id === id && (r.versions === '*' || r.versions.includes(version)));
    if (revoked) return { ok: false, reason: 'revoked', message: revoked.reason };
    if (record.source === 'registry' && !vouches(record.keyId, deps.keys))
      return { ok: false, reason: 'untrusted', message: KEY_GONE };
    return { ok: true };
  };
}

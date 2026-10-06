import { createHmac } from 'node:crypto';

import { matchPatternList } from '../config/parse';
import type { OpenSshKnownHost } from '../types';

export type KnownHostMatch = 'match' | 'mismatch' | 'revoked' | 'unknown';

/** How known_hosts names a host: `host` on port 22, `[host]:port` otherwise, lower-case. */
export function knownHostName(host: string, port: number): string {
  const name = host.toLowerCase();
  return port === 22 ? name : `[${name}]:${port}`;
}

/** `|1|salt|hash`: HMAC-SHA1 of the name keyed with the salt (both base64). */
function hashedMatches(hashedHost: string, name: string): boolean {
  const [, , salt, hash] = hashedHost.split('|');
  if (salt === undefined || hash === undefined) return false;
  return createHmac('sha1', Buffer.from(salt, 'base64')).update(name).digest('base64') === hash;
}

function hostMatches(entry: OpenSshKnownHost, name: string): boolean {
  if (entry.hashed) return entry.hosts.some((hashedHost) => hashedMatches(hashedHost, name));
  return matchPatternList(entry.hosts, name, true);
}

/**
 * Checks a server's key against known_hosts entries, as ssh(1) would: a key on any `@revoked` line is revoked
 * (whatever host it names); otherwise the host's entries of the same key type decide match or mismatch, and a key
 * type with no entry is unknown. `@cert-authority` lines are reported by the reader but never trusted (v1).
 */
export function matchKnownHost(
  entries: OpenSshKnownHost[],
  host: string,
  port: number,
  keyType: string,
  keyBase64: string,
): KnownHostMatch {
  if (entries.some((entry) => entry.marker === '@revoked' && entry.keyBase64 === keyBase64)) return 'revoked';
  const name = knownHostName(host, port);
  const candidates = entries.filter(
    (entry) => entry.marker === null && entry.keyType === keyType && hostMatches(entry, name),
  );
  if (candidates.length === 0) return 'unknown';
  return candidates.some((entry) => entry.keyBase64 === keyBase64) ? 'match' : 'mismatch';
}

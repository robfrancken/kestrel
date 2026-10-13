import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { suiteError, type KnownHost } from '@suite/contracts';
import { readOpenSshKnownHosts, type OpenSshKnownHost } from '@suite/ssh';

import { defineHandlers } from '../server/handlers';

// knownHosts.* (spec 02 §5.6): {brand}'s own entries plus the user's ~/.ssh/known_hosts, which is read-only to {brand}
// (spec 01 §4.8). OpenSSH entries get stable ids with this prefix so `remove` can tell them apart.

const OPENSSH_ID = 'openssh:';

/** 'SHA256:…' as OpenSSH prints it: the SHA-256 of the decoded key, base64 without padding. */
const fingerprint = (keyBase64: string): string =>
  `SHA256:${createHash('sha256').update(Buffer.from(keyBase64, 'base64')).digest('base64').replace(/=+$/, '')}`;

/** `[host]:port` or `host`; hashed names (`|1|…`) stay as they are, on port 22. */
function hostAndPort(pattern: string): { host: string; port: number } {
  const bracketed = /^\[(.+)\]:(\d+)$/.exec(pattern);
  return bracketed
    ? { host: bracketed[1] ?? pattern, port: Number(bracketed[2]) }
    : { host: pattern, port: 22 };
}

/** OpenSSH records no date per entry; the file's modification time is the closest thing to "added at". */
function openSshFileTime(): string {
  try {
    return statSync(path.join(homedir(), '.ssh', 'known_hosts')).mtime.toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

function fromOpenSsh(entries: OpenSshKnownHost[]): KnownHost[] {
  const addedAt = openSshFileTime();
  const all = entries
    .filter((entry) => entry.marker === null)
    .flatMap((entry) =>
      entry.hosts.map((pattern): KnownHost => {
        const id = createHash('sha256')
          .update(`${pattern} ${entry.keyType} ${entry.keyBase64}`)
          .digest('hex');
        return {
          id: `${OPENSSH_ID}${id.slice(0, 32)}`,
          ...hostAndPort(pattern),
          keyType: entry.keyType,
          fingerprintSha256: fingerprint(entry.keyBase64),
          addedAt,
          source: 'openssh',
        };
      }),
    );
  // The same host and key listed twice is one entry: ids must be unique.
  return [...new Map(all.map((k) => [k.id, k])).values()];
}

export default defineHandlers({
  'knownHosts.list': async (_params, { services }) => [
    ...services.store.knownHosts.list(),
    ...fromOpenSsh(await readOpenSshKnownHosts()),
  ],
  'knownHosts.remove': ({ id }, { services: { store } }) => {
    if (id.startsWith(OPENSSH_ID))
      throw suiteError('INVALID_INPUT', 'Entries from ~/.ssh/known_hosts are read-only', {
        hint: 'Remove it from ~/.ssh/known_hosts instead.',
      });
    if (!store.knownHosts.list().some((k) => k.id === id))
      throw suiteError('NOT_FOUND', `Known host ${id} not found`);
    store.knownHosts.remove(id);
  },
});

import { createHash } from 'node:crypto';

import {
  PROVISION_KEY_MAX_BYTES,
  PROVISION_KEYS_MAX,
  PROVISION_KEYS_MAX_BYTES,
  PROVISION_LOGIN_KEYS_MAX,
  sshPublicKeyIssue,
  sshPublicKeyParts,
  type ProvisionLoginKey,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { checkMarker } from '#core/servers/frame';
import { shellQuote } from '#core/util/shell-quote';
import { framedLines } from '#core/servers/frame';
import { runRemote, withSignal } from '#core/servers/remote';
import { cutUtf8 } from '../text';

// The provisioning login's public keys (deploy Phase 3 plan §3.1): its `~/.ssh/authorized_keys`, which the Server
// sends and anyone with that login can write, so it is parsed here as untrusted text. Each line that holds a key is
// listed with the SHA-256 fingerprint computed here, as `ssh-keygen -lf` prints it; only a line without options, of an
// allowed type and size, is offered for the deploy user, as it is: copying a `from=` or `command=` key without its
// options would widen it. No private key is ever read.

/** The read script's first line, so tests can tell it apart. */
export const LOGIN_KEYS_HEADER = '# login keys (read-only)';
/** As much of the file as is read, as the plan says (§3.1). */
export const LOGIN_KEYS_MAX_BYTES = 64 * 1024;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;
const TYPE_MAX = 64;

/** OpenSSH's SHA256 fingerprint: base64 of the key's SHA-256, without padding. */
export const fingerprintOf = (blob: Uint8Array): string =>
  `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;

/** Every line of `text` that holds a key, at most PROVISION_LOGIN_KEYS_MAX of them, each field cut to its limit. */
export function loginKeys(text: string): ProvisionLoginKey[] {
  const keys: ProvisionLoginKey[] = [];
  for (const raw of text.split('\n')) {
    if (keys.length === PROVISION_LOGIN_KEYS_MAX) break;
    const line = raw.replace(/\r$/, '').trim();
    if (line === '' || line.startsWith('#')) continue;
    const parts = sshPublicKeyParts(line);
    if (parts === null) continue;
    const offered = sshPublicKeyIssue(line) === null;
    keys.push({
      type: parts.type.replace(CONTROL, '').slice(0, TYPE_MAX),
      fingerprint: fingerprintOf(parts.blob),
      comment: cutUtf8(parts.comment.replace(CONTROL, ''), PROVISION_KEY_MAX_BYTES),
      offered,
      line: offered ? line : null,
    });
  }
  return keys;
}

/**
 * The keys a profile suggests: each offered key once, whatever its comment (its first line kept), within the profile's
 * limits of PROVISION_KEYS_MAX lines and PROVISION_KEYS_MAX_BYTES together, so the suggestion is always a valid one.
 */
export function suggestedKeys(keys: readonly ProvisionLoginKey[]): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  let bytes = 0;
  for (const { fingerprint, line } of keys) {
    if (line === null || seen.has(fingerprint) || lines.length === PROVISION_KEYS_MAX) continue;
    const size = Buffer.byteLength(line, 'utf8') + 1;
    if (bytes + size > PROVISION_KEYS_MAX_BYTES) continue;
    seen.add(fingerprint);
    lines.push(line);
    bytes += size;
  }
  return lines;
}

/** The login's own `~/.ssh/authorized_keys`, read as the login: its first LOGIN_KEYS_MAX_BYTES, as base64, framed. */
export function loginKeysScript(marker: string): string {
  checkMarker(marker);
  return [
    LOGIN_KEYS_HEADER,
    `K=${shellQuote(marker)}`,
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
    'f="$HOME/.ssh/authorized_keys"',
    `if [ -f "$f" ] && [ -r "$f" ]; then say keys "$(head -c ${LOGIN_KEYS_MAX_BYTES} -- "$f" | base64 | tr -d '\\n')"; fi`,
    'true',
  ].join('\n');
}

/** The login's keys file as text ('' without one), cut to LOGIN_KEYS_MAX_BYTES whatever the Server sent. */
export async function readLoginKeys(
  session: SshSession,
  marker: string,
  signal?: AbortSignal,
): Promise<string> {
  const output = await runRemote(session, loginKeysScript(marker), 'read the login’s keys', {
    ...withSignal(signal),
    maxOutputBytes: 128 * 1024,
  });
  const encoded = framedLines(output, marker).find(([key]) => key === 'keys')?.[1] ?? '';
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return '';
  return Buffer.from(encoded, 'base64').subarray(0, LOGIN_KEYS_MAX_BYTES).toString('utf8');
}

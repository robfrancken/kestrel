import { readFile } from 'node:fs/promises';

import ssh2, { type ParsedKey } from 'ssh2';

// Private keys for publickey authentication: OpenSSH, PEM and PPK (v2) formats, ed25519/ECDSA/RSA, as ssh2 reads
// them. A passphrase is requested only for a key that turns out to be encrypted, and its buffer is zeroed after use.

export type KeyResult =
  | { kind: 'key'; key: ParsedKey }
  /** `note` explains a skip in SSH_AUTH_FAILED; null when skipping is unremarkable (a missing default key). */
  | { kind: 'skip'; note: string | null };

/** Passphrase attempts per key: the first, then one retry after a wrong passphrase. */
const PASSPHRASE_ATTEMPTS = 2;

const NEEDS_PASSPHRASE = /no passphrase given/i;

function parse(data: Buffer, passphrase?: Buffer): ParsedKey | Error {
  const parsed = ssh2.utils.parseKey(data, passphrase);
  // parseKey returns an array for files with several keys; the first private key is the one.
  const key = Array.isArray(parsed) ? (parsed as ParsedKey[])[0] : parsed;
  return key ?? new Error('no key in file');
}

export async function loadPrivateKey(
  file: string,
  getPassphrase: () => Promise<string | null>,
  debug: (message: string) => void,
): Promise<KeyResult> {
  let data: Buffer;
  try {
    data = await readFile(file);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    debug(`key ${file}: cannot read (${String(code)})`);
    return { kind: 'skip', note: code === 'ENOENT' ? null : `key ${file}: cannot read` };
  }

  const plain = parse(data);
  if (!(plain instanceof Error)) {
    return plain.isPrivateKey()
      ? { kind: 'key', key: plain }
      : { kind: 'skip', note: `key ${file}: not a private key` };
  }
  if (!NEEDS_PASSPHRASE.test(plain.message)) {
    debug(`key ${file}: unsupported format`);
    return { kind: 'skip', note: `key ${file}: unsupported key format` };
  }

  for (let attempt = 1; attempt <= PASSPHRASE_ATTEMPTS; attempt += 1) {
    const text = await getPassphrase();
    if (text === null) {
      debug(`key ${file}: no passphrase given`);
      return { kind: 'skip', note: `key ${file}: no passphrase` };
    }
    const passphrase = Buffer.from(text, 'utf8');
    let parsed: ParsedKey | Error;
    try {
      parsed = parse(data, passphrase);
    } finally {
      passphrase.fill(0);
    }
    if (!(parsed instanceof Error) && parsed.isPrivateKey()) return { kind: 'key', key: parsed };
    debug(`key ${file}: wrong passphrase (attempt ${attempt})`);
  }
  return { kind: 'skip', note: `key ${file}: wrong passphrase` };
}

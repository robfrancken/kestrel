import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, scrypt } from 'node:crypto';

import { canonicalJson } from '../util/canonical';
import { SYNC_KDF, type SyncEncryption } from './format';

// Sync's encryption (WP 5.20 plan §3.3; briefs/sync-plan.md changes 1 and 8). The passphrase gives a key with scrypt
// at format 1's fixed cost; the manifest's verifier checks it; each secret is sealed with AES-256-GCM, bound by its
// AAD to its connection, key and endpoint, so a ciphertext moved anywhere else doesn't open; and secretsMac lets a
// changed password change the entity hash without any plain hash of it existing. Sealing and the MAC each use their
// own HKDF subkey of the passphrase's key. The key never leaves this module: a SyncKey serialises as "[sealed]".

/** The passphrase's key, held here only. Opaque: it serialises as "[sealed]". */
export interface SyncKey {
  readonly sealed: true;
  toJSON(): string;
}

const keys = new WeakMap<SyncKey, Buffer>();

function bytesOf(key: SyncKey): Buffer {
  const bytes = keys.get(key);
  if (!bytes) throw new Error('Not a SyncKey');
  return bytes;
}

/** A subkey of the passphrase's key for one use: sealing and the MAC never share a key (review of #495). */
const subkey = (key: SyncKey, use: 'seal' | 'mac'): Buffer =>
  Buffer.from(hkdfSync('sha256', bytesOf(key), Buffer.alloc(0), `suite-sync/1/${use}`, 32));

/** scrypt's memory for N 2^17, r 8 is 128 MiB; the limit leaves room for that and no more. */
const MAXMEM = 256 * 1024 * 1024;
const VERIFIER_TEXT = 'suite-sync-verifier';
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** A sealed value's longest text: the envelope's cap on a secret. */
const SEALED_MAX = 8192;

/** A random salt for a new manifest: 16 bytes, base64url. */
export const newSalt = (): string => randomBytes(16).toString('base64url');

/** The key for `passphrase` (NFC, so one passphrase typed on two systems is one key) and the manifest's salt. */
export function deriveKey(passphrase: string, salt: string): Promise<SyncKey> {
  return new Promise((resolve, reject) => {
    scrypt(
      passphrase.normalize('NFC'),
      Buffer.from(salt, 'base64url'),
      32,
      { N: SYNC_KDF.N, r: SYNC_KDF.r, p: SYNC_KDF.p, maxmem: MAXMEM },
      (error, derived) => {
        if (error) return reject(error);
        const key: SyncKey = { sealed: true, toJSON: () => '[sealed]' };
        keys.set(key, derived);
        resolve(key);
      },
    );
  });
}

/** The AAD that binds the manifest's verifier to its salt. */
const manifestAad = (salt: string): string => canonicalJson(['suite-sync/1/manifest', salt]);

/**
 * The AAD that binds a sealed secret to its connection, secret key and endpoint (plan §3.4's fingerprint): a JSON array,
 * so no part can hold a separator that makes two different triples read the same (review of #495, item 1).
 */
export const secretAad = (connectionId: string, secretKey: string, endpoint: string): string =>
  canonicalJson(['suite-sync/1/connection', connectionId, secretKey, endpoint]);

/** `text` sealed: base64url(iv ‖ tag ‖ ciphertext), with a fresh IV each time. */
export function seal(key: SyncKey, text: string, aad: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', subkey(key, 'seal'), iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

/** The text a sealed value holds, or null: malformed, tampered, sealed with another key, or bound to other AAD. */
export function open(key: SyncKey, sealed: string, aad: string): string | null {
  if (sealed.length > SEALED_MAX || !/^[A-Za-z0-9_-]+$/.test(sealed)) return null;
  const bytes = Buffer.from(sealed, 'base64url');
  if (bytes.length < IV_BYTES + TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', subkey(key, 'seal'), bytes.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString(
      'utf8',
    );
  } catch {
    return null;
  }
}

/** A manifest's encryption block for `key`, derived with `salt`: format 1's KDF and the verifier. */
export function newEncryption(key: SyncKey, salt: string): SyncEncryption {
  return { ...SYNC_KDF, salt, verifier: seal(key, VERIFIER_TEXT, manifestAad(salt)) };
}

/** Whether `key` opens the manifest's verifier: how a passphrase is checked. */
export function opensVerifier(key: SyncKey, encryption: SyncEncryption): boolean {
  return open(key, encryption.verifier, manifestAad(encryption.salt)) === VERIFIER_TEXT;
}

/**
 * HMAC-SHA256, under a subkey HKDF derives from the key (never the sealing key itself), of the sorted
 * [secret key, plaintext] pairs: part of an entity's hash, so a changed password alone syncs while no plain hash of a
 * secret exists anywhere (change 1).
 */
export function secretsMac(key: SyncKey, pairs: readonly (readonly [string, string])[]): string {
  const sorted = [...pairs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHmac('sha256', subkey(key, 'mac')).update(canonicalJson(sorted)).digest('base64url');
}

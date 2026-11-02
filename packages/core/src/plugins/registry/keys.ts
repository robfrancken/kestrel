import { createHash, createPublicKey, type KeyObject } from 'node:crypto';

import BUILT_IN from './keys.json';

// The registry's public keys (WP 5.2 §3.2), built into the app. `active` and `next` verify a newly fetched list;
// `retired` (a routine rotation) still verifies the cached list, and installs recorded under it stay trusted;
// `revoked` (a compromise) verifies nothing, and installs recorded under it become untrusted. Until the maintainer adds
// the keys (`pnpm plugins:registry keygen`), the list is empty and the registry is `notSetUp`.

export type RegistryKeyStatus = 'active' | 'next' | 'retired' | 'revoked';

export interface RegistryKey {
  keyId: string;
  /** Base64 of the 32-byte raw Ed25519 public key. */
  publicKey: string;
  status: RegistryKeyStatus;
}

export const REGISTRY_KEYS: readonly RegistryKey[] = BUILT_IN;

/** Ed25519's SPKI DER prefix: the 32 raw key bytes follow it. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** The raw key's bytes, or null when it isn't 32 bytes of base64. */
function rawKey(publicKey: string): Buffer | null {
  const raw = Buffer.from(publicKey, 'base64');
  return raw.length === 32 && raw.toString('base64') === publicKey ? raw : null;
}

/** A key's id: the first 16 hex characters of the SHA-256 of its raw bytes. */
export function keyIdOf(publicKey: string): string | null {
  const raw = rawKey(publicKey);
  return raw === null ? null : createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

/** The key as a node:crypto public key, or null when it isn't a valid Ed25519 key. */
export function publicKeyObject(publicKey: string): KeyObject | null {
  const raw = rawKey(publicKey);
  if (raw === null) return null;
  try {
    return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/** Whether installs recorded under `keyId` are still vouched for: a built-in active, next or retired key. */
export const vouches = (keyId: string | null, keys: readonly RegistryKey[]): boolean =>
  keyId !== null && keys.some((key) => key.keyId === keyId && key.status !== 'revoked');

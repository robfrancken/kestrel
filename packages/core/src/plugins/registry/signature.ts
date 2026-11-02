import { verify } from 'node:crypto';

import type { RegistryProblem } from '@suite/contracts';
import { z } from 'zod';

import { publicKeyObject, type RegistryKey } from './keys';

// The one file the registry serves (WP 5.2 §3.2): `registry.json`, `{ format: 1, keyId, signature, index }`, where
// `index` is the exact text of the list and `signature` is Ed25519 over a domain prefix and that text's UTF-8 bytes.
// One file, so no cache can pair a new list with an old signature (approval change 4). The outer file is parsed only to
// find the signature, with a strict schema; the index text is parsed only after its signature verifies.

/** Keeps a registry key from being usable to sign anything else. */
export const REGISTRY_PREFIX = 'suite-driver-registry/index/v1\n';
/** The index text's cap. */
export const MAX_INDEX_BYTES = 4 * 1024 * 1024;
/** registry.json's cap: the index text plus the envelope. */
export const MAX_REGISTRY_BYTES = MAX_INDEX_BYTES + 1024;

/** A refused list, with its REGISTRY_PROBLEMS reason and words for the user. */
export class RegistryError extends Error {
  constructor(
    readonly reason: RegistryProblem,
    message: string,
  ) {
    super(message);
    this.name = 'RegistryError';
  }
}

const SIGNATURE_BYTES = 64;
const OuterSchema = z.strictObject({
  format: z.literal(1),
  keyId: z.string().regex(/^[0-9a-f]{16}$/),
  signature: z
    .string()
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
    .refine((text) => Buffer.from(text, 'base64').length === SIGNATURE_BYTES, 'A signature is 64 bytes'),
  index: z
    .string()
    // A lone surrogate becomes U+FFFD in the signed bytes, so the text verified wouldn't be the text parsed.
    .refine((text) => !/\p{Cs}/u.test(text), 'The index is well-formed UTF-16')
    .refine((text) => Buffer.byteLength(text, 'utf8') <= MAX_INDEX_BYTES, 'The index is over 4 MiB'),
});

/** The bytes the signature covers: the prefix and the index text, as UTF-8. */
export const signedMessage = (indexText: string): Buffer => Buffer.from(REGISTRY_PREFIX + indexText, 'utf8');

/**
 * Verifies `registry.json` and answers the key that signed it and the index text. A newly fetched list must be signed
 * by an `active` or `next` key; with `cached: true` a `retired` key verifies it too. Throws RegistryError: `invalid`
 * (the envelope), `unknownKey`, `keyRetired`, `keyRevoked` or `signatureInvalid`.
 */
export function openSignedRegistry(
  file: Uint8Array,
  keys: readonly RegistryKey[],
  opts: { cached: boolean },
): { keyId: string; indexText: string } {
  if (file.byteLength > MAX_REGISTRY_BYTES)
    throw new RegistryError('tooLarge', 'The registry list is too large.');
  let outer: unknown;
  try {
    outer = JSON.parse(Buffer.from(file).toString('utf8'));
  } catch {
    throw new RegistryError('invalid', "The registry list isn't valid JSON.");
  }
  const parsed = OuterSchema.safeParse(outer);
  if (!parsed.success) throw new RegistryError('invalid', "The registry list's envelope isn't valid.");
  const { keyId, signature, index } = parsed.data;
  const key = keys.find((candidate) => candidate.keyId === keyId);
  if (!key)
    throw new RegistryError('unknownKey', 'The registry list was signed by a key this version doesn’t know.');
  if (key.status === 'revoked')
    throw new RegistryError('keyRevoked', 'The registry list was signed by a withdrawn key.');
  if (key.status === 'retired' && !opts.cached)
    throw new RegistryError('keyRetired', 'The registry list was signed by a retired key.');
  const publicKey = publicKeyObject(key.publicKey);
  const ok =
    publicKey !== null && verify(null, signedMessage(index), publicKey, Buffer.from(signature, 'base64'));
  if (!ok) throw new RegistryError('signatureInvalid', "The registry list's signature doesn't match.");
  return { keyId, indexText: index };
}

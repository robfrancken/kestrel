import { createHash } from 'node:crypto';

import { suiteError } from '@suite/contracts';

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The raw public key blob of a base64 key, as found in known_hosts and *.pub files. */
export function decodeKey(keyBase64: string): Buffer {
  const text = keyBase64.trim();
  if (!BASE64.test(text) || text.length % 4 === 1)
    throw suiteError('INVALID_INPUT', 'The SSH key is not valid base64');
  return Buffer.from(text, 'base64');
}

/** 'SHA256:' and the unpadded base64 SHA-256 of the key blob, as `ssh-keygen -l` prints it. */
export function fingerprintOf(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
}

export function fingerprintSha256(keyBase64: string): string {
  return fingerprintOf(decodeKey(keyBase64));
}

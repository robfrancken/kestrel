import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// A process-local key: secrets the runtime must reuse after connecting (new sessions, reconnects, tool endpoints)
// are kept encrypted, so no runtime object, dump or log line ever holds the plaintext (spec 01 §4.7).
const KEY = randomBytes(32);

/** An encrypted secret. Opaque: it serializes as "[sealed]". */
export interface Sealed {
  readonly sealed: true;
  toJSON(): string;
}

const boxes = new WeakMap<Sealed, { iv: Buffer; data: Buffer; tag: Buffer }>();

export function seal(plaintext: string | null): Sealed | null {
  if (plaintext === null) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const box: Sealed = { sealed: true, toJSON: () => '[sealed]' };
  boxes.set(box, { iv, data, tag: cipher.getAuthTag() });
  return box;
}

export function unseal(box: Sealed | null): string | null {
  if (box === null) return null;
  const parts = boxes.get(box);
  if (!parts) return null;
  const decipher = createDecipheriv('aes-256-gcm', KEY, parts.iv);
  decipher.setAuthTag(parts.tag);
  return Buffer.concat([decipher.update(parts.data), decipher.final()]).toString('utf8');
}

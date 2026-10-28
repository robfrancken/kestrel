import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';

// The CI's key pair (deploy Phase 4 plan §3.6; DEPLOY-43, review focus 6): ed25519, made in the core's memory with
// node:crypto, never by a tool and never on the Server, since its private half leaves for the CI. The private key is
// OpenSSH's own unencrypted `openssh-key-v1` format, which every OpenSSH client reads. It is never written to disk:
// the plan holds it until main.copySecret takes it, then drops it.

export interface CiKeyPair {
  /** `ssh-ed25519 <blob>`, without a comment. */
  publicKey: string;
  fingerprint: string;
  /** The OpenSSH private key file's text. */
  privateKey: string;
}

const KEY_TYPE = 'ssh-ed25519';
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** SSH's wire string: a 4-byte length, then the bytes. */
function sshString(value: Buffer | string): Buffer {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

const uint32 = (value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

/** `SHA256:<base64 without padding>` of a public key's blob, as ssh-keygen prints it; null for a blob that isn't base64. */
export function fingerprintOf(blob: string): string | null {
  if (!BASE64.test(blob)) return null;
  const digest = createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64');
  return `SHA256:${digest.replace(/=+$/, '')}`;
}

/** A new ed25519 pair whose private key file carries `comment`. */
export function ciKeyPair(comment: string): CiKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x ?? '', 'base64url');
  const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d ?? '', 'base64url');
  if (pub.length !== 32 || seed.length !== 32)
    throw new Error('node:crypto gave an ed25519 key of another size');
  const blob = Buffer.concat([sshString(KEY_TYPE), sshString(pub)]);
  // The private section: two equal check numbers, the key (seed then public half), its comment, then padding to 8.
  const check = randomBytes(4).readUInt32BE();
  const secret = Buffer.concat([seed, pub]);
  const section = Buffer.concat([
    uint32(check),
    uint32(check),
    sshString(KEY_TYPE),
    sshString(pub),
    sshString(secret),
    sshString(comment),
  ]);
  const padding = Buffer.from(Array.from({ length: (8 - (section.length % 8)) % 8 }, (_, n) => n + 1));
  const file = Buffer.concat([
    Buffer.from('openssh-key-v1\0', 'latin1'),
    sshString('none'),
    sshString('none'),
    sshString(''),
    uint32(1),
    sshString(blob),
    sshString(Buffer.concat([section, padding])),
  ]);
  const encoded = file.toString('base64').match(/.{1,70}/g) ?? [];
  seed.fill(0);
  secret.fill(0);
  section.fill(0);
  const text = [
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    ...encoded,
    '-----END OPENSSH PRIVATE KEY-----',
    '',
  ].join('\n');
  file.fill(0);
  const base64 = blob.toString('base64');
  return { publicKey: `${KEY_TYPE} ${base64}`, fingerprint: fingerprintOf(base64)!, privateKey: text };
}

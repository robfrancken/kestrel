import { createCipheriv, createHash, createHmac, generateKeyPairSync } from 'node:crypto';

import ssh2 from 'ssh2';

// Private keys in every format the auth code must read, generated per test run (nothing secret is committed).

const sshString = (data: Buffer | string) => {
  const body = typeof data === 'string' ? Buffer.from(data) : data;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
};

/** An SSH mpint from a JWK base64url field: big-endian, with a leading zero when the top bit is set. */
const mpint = (base64url: string | undefined) => {
  let bytes = Buffer.from(base64url ?? '', 'base64url');
  if (bytes.length > 0 && (bytes[0] ?? 0) & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes]);
  return sshString(bytes);
};

/** A PuTTY PPK v2 RSA key (the PPK version ssh2 reads), optionally encrypted with aes256-cbc. */
export function rsaPpk(passphrase?: string): string {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = privateKey.export({ format: 'jwk' });
  const encryption = passphrase === undefined ? 'none' : 'aes256-cbc';
  const comment = 'test-key';
  const publicBlob = Buffer.concat([sshString('ssh-rsa'), mpint(jwk.e), mpint(jwk.n)]);
  let privateBlob = Buffer.concat([mpint(jwk.d), mpint(jwk.p), mpint(jwk.q), mpint(jwk.qi)]);
  if (passphrase !== undefined) {
    const padding = (16 - (privateBlob.length % 16)) % 16;
    privateBlob = Buffer.concat([
      privateBlob,
      createHash('sha1').update(privateBlob).digest().subarray(0, padding),
    ]);
  }
  const macKey = createHash('sha1')
    .update('putty-private-key-file-mac-key')
    .update(passphrase ?? '')
    .digest();
  const mac = createHmac('sha1', macKey)
    .update(
      Buffer.concat([
        sshString('ssh-rsa'),
        sshString(encryption),
        sshString(comment),
        sshString(publicBlob),
        sshString(privateBlob),
      ]),
    )
    .digest('hex');
  let storedPrivate = privateBlob;
  if (passphrase !== undefined) {
    const key = Buffer.concat([
      createHash('sha1')
        .update(Buffer.from([0, 0, 0, 0]))
        .update(passphrase)
        .digest(),
      createHash('sha1')
        .update(Buffer.from([0, 0, 0, 1]))
        .update(passphrase)
        .digest(),
    ]).subarray(0, 32);
    const cipher = createCipheriv('aes-256-cbc', key, Buffer.alloc(16));
    cipher.setAutoPadding(false);
    storedPrivate = Buffer.concat([cipher.update(privateBlob), cipher.final()]);
  }
  const lines = (data: Buffer) => data.toString('base64').match(/.{1,64}/g) ?? [];
  const publicLines = lines(publicBlob);
  const privateLines = lines(storedPrivate);
  return [
    'PuTTY-User-Key-File-2: ssh-rsa',
    `Encryption: ${encryption}`,
    `Comment: ${comment}`,
    `Public-Lines: ${publicLines.length}`,
    ...publicLines,
    `Private-Lines: ${privateLines.length}`,
    ...privateLines,
    `Private-MAC: ${mac}`,
    '',
  ].join('\n');
}

/** OpenSSH-format ("BEGIN OPENSSH PRIVATE KEY") keys, as ssh-keygen writes them by default. */
export function openSshKey(type: 'ed25519' | 'rsa' | 'ecdsa', passphrase?: string): string {
  const options: { passphrase?: string; cipher?: string; rounds?: number } =
    passphrase === undefined ? {} : { passphrase, cipher: 'aes256-ctr', rounds: 4 };
  const generate = ssh2.utils.generateKeyPairSync as (
    keyType: string,
    opts: { bits?: number; passphrase?: string; cipher?: string; rounds?: number },
  ) => { private: string };
  if (type === 'rsa') return generate('rsa', { bits: 2048, ...options }).private;
  if (type === 'ecdsa') return generate('ecdsa', { bits: 256, ...options }).private;
  return generate('ed25519', options).private;
}

/** Traditional PEM keys ("BEGIN RSA PRIVATE KEY", "BEGIN EC PRIVATE KEY"), optionally encrypted. */
export function pemKey(type: 'rsa' | 'ecdsa', passphrase?: string): string {
  const encryption = passphrase === undefined ? {} : { cipher: 'aes-128-cbc', passphrase };
  if (type === 'rsa') {
    return generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
      type: 'pkcs1',
      format: 'pem',
      ...encryption,
    }) as string;
  }
  return generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({
    type: 'sec1',
    format: 'pem',
    ...encryption,
  }) as string;
}

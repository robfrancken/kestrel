import { createPublicKey, verify } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { ed25519AuthPlugin, ed25519PublicKey, ed25519Sign } from '../src/auth/ed25519';

// MariaDB's client_ed25519 (WP 1.2 item 2). The vectors come from a MariaDB 11.8 server, not from this code:
//   INSTALL SONAME 'auth_ed25519';
//   CREATE USER x IDENTIFIED VIA ed25519 USING PASSWORD('secret');   SHOW CREATE USER x;
// prints the public key the server derives from the password. Signatures are checked with Node's own Ed25519
// verify against that key, so neither half of the test trusts the implementation under test.

const VECTORS = [
  { password: 'secret', publicKey: 'ZIgUREUg5PVgQ6LskhXmO+eZLS0nC8be6HPjYWR4YJY' },
  { password: 'pässwörd 🦄', publicKey: 'EoddE6sYiFlK5FKMtlKR7GolMdKZwDwPdFU/zedJK1w' },
];

const keyObject = (base64: string) =>
  createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(base64, 'base64').toString('base64url') },
    format: 'jwk',
  });

describe('ed25519PublicKey', () => {
  it.each(VECTORS)('matches the key MariaDB derives from "$password"', ({ password, publicKey }) => {
    expect(ed25519PublicKey(Buffer.from(password, 'utf8')).toString('base64').replace(/=+$/, '')).toBe(
      publicKey,
    );
  });
});

describe('ed25519Sign', () => {
  it.each(VECTORS)(
    'signs a scramble so that standard Ed25519 verify accepts it ("$password")',
    ({ password, publicKey }) => {
      const scramble = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8');
      const signature = ed25519Sign(Buffer.from(password, 'utf8'), scramble);
      expect(signature).toHaveLength(64);
      expect(verify(null, scramble, keyObject(publicKey), signature)).toBe(true);
      expect(
        verify(null, Buffer.from('another scramble, 32 bytes long!'), keyObject(publicKey), signature),
      ).toBe(false);
    },
  );

  it('is deterministic', () => {
    const scramble = Buffer.alloc(32, 7);
    expect(ed25519Sign(Buffer.from('x'), scramble)).toEqual(ed25519Sign(Buffer.from('x'), scramble));
  });
});

describe('ed25519AuthPlugin', () => {
  it("answers the server's 32-byte scramble with the signature, ignoring a trailing NUL", () => {
    const scramble = Buffer.alloc(32, 3);
    const handler = ed25519AuthPlugin()({
      connection: { config: { password: 'secret' } } as never,
      command: '',
    });
    const answer = handler(Buffer.concat([scramble, Buffer.from([0])]));
    expect(answer).toEqual(ed25519Sign(Buffer.from('secret'), scramble));
  });
});

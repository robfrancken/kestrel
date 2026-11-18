import { createHash, createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { scramVerifier, sendsVerifier } from '../src/security/scram';

// The SCRAM-SHA-256 verifier the driver sends instead of a password (WP 5.11 plan §2.6, Q5): what Postgres stores for
// `PASSWORD '…'`, so the password itself never reaches the server's logs, pg_stat_activity or pg_stat_statements.
// Checked against RFC 7677's published exchange, not against the code's own output.

// RFC 7677 §3: user "user", password "pencil".
const SALT = Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64');
const AUTH_MESSAGE =
  'n=user,r=rOprNGfwEbeRWgbNEkqO,' +
  'r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096,' +
  'c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0';
const CLIENT_PROOF = 'dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=';
const SERVER_SIGNATURE = '6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=';

/** The verifier's parts, as Postgres reads `SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>`. */
function parse(verifier: string) {
  const match = /^SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):(.+)$/.exec(verifier);
  if (!match) throw new Error(`Not a SCRAM verifier: ${verifier}`);
  const [, iterations = '', salt = '', storedKey = '', serverKey = ''] = match;
  return {
    iterations: Number(iterations),
    salt: Buffer.from(salt, 'base64'),
    storedKey: Buffer.from(storedKey, 'base64'),
    serverKey: Buffer.from(serverKey, 'base64'),
  };
}

describe('scramVerifier', () => {
  it('derives the keys of RFC 7677’s exchange', () => {
    const { iterations, salt, storedKey, serverKey } = parse(scramVerifier('pencil', SALT));
    expect(iterations).toBe(4096);
    expect(salt.equals(SALT)).toBe(true);
    // The server signature proves ServerKey.
    expect(createHmac('sha256', serverKey).update(AUTH_MESSAGE).digest('base64')).toBe(SERVER_SIGNATURE);
    // The client proof gives back ClientKey; StoredKey is its hash.
    const signature = createHmac('sha256', storedKey).update(AUTH_MESSAGE).digest();
    const clientKey = Buffer.from(
      Buffer.from(CLIENT_PROOF, 'base64').map((byte, i) => byte ^ (signature[i] ?? 0)),
    );
    expect(createHash('sha256').update(clientKey).digest().equals(storedKey)).toBe(true);
  });

  it('never holds the password, and a fresh salt makes a different verifier', () => {
    const verifier = scramVerifier('pencil', SALT);
    expect(verifier).not.toContain('pencil');
    expect(scramVerifier('pencil', Buffer.alloc(16, 7))).not.toBe(verifier);
  });
});

describe('sendsVerifier', () => {
  it('is true for any ASCII password, which Postgres hashes unchanged (review of #227)', () => {
    for (const password of [
      'pencil',
      "it's a \\ test ~!",
      ' leading space',
      'tab\there',
      'bell\u0007',
      'del\u007f',
    ])
      expect(sendsVerifier(password), JSON.stringify(password)).toBe(true);
  });

  it('is false for anything outside ASCII, and for an empty password', () => {
    for (const password of ['pässword', 'soft\u00adhyphen', 'nbsp\u00a0', '']) {
      expect(sendsVerifier(password), JSON.stringify(password)).toBe(false);
    }
  });
});

import { createHmac } from 'node:crypto';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  deriveKey,
  newEncryption,
  newSalt,
  open,
  opensVerifier,
  seal,
  secretAad,
  secretsMac,
  type SyncKey,
} from '#core/sync/crypto';

// WP 5.20 plan §3.3 and briefs/sync-plan.md change 1: the passphrase's key (scrypt), the manifest's verifier, each
// secret sealed with AES-256-GCM bound to its connection, key and endpoint, and the keyed MAC that lets a changed
// password sync without a plain hash of it anywhere.

const PASSPHRASE = 'correct horse battery staple';
let salt: string;
let key: SyncKey;

beforeAll(async () => {
  salt = newSalt();
  key = await deriveKey(PASSPHRASE, salt);
}, 30_000);

describe('sealing', () => {
  it('round trip', () => {
    const aad = secretAad('c1', 'dbPassword', 'postgres://db:5432');
    const sealed = seal(key, 'hunter2', aad);
    expect(sealed).not.toContain('hunter2');
    expect(open(key, sealed, aad)).toBe('hunter2');
    // A fresh IV each time.
    expect(seal(key, 'hunter2', aad)).not.toBe(sealed);
  });

  it('a flipped tag, IV or ciphertext byte opens to null', () => {
    const aad = secretAad('c1', 'dbPassword', 'e');
    const bytes = Buffer.from(seal(key, 'hunter2', aad), 'base64url');
    // iv(12) ‖ tag(16) ‖ ciphertext
    for (const at of [0, 12, 28, bytes.length - 1]) {
      const flipped = Buffer.from(bytes);
      flipped[at] = (flipped[at] ?? 0) ^ 1;
      expect(open(key, flipped.toString('base64url'), aad), `byte ${at}`).toBeNull();
    }
    for (const junk of ['', 'not base64!', 'AAAA', 'A'.repeat(100_000)])
      expect(open(key, junk, aad)).toBeNull();
  });

  // Review of #495, item 1: the AAD is an encoding with no separator to slide, so no two (id, key, endpoint) collide.
  it('the AAD of different parts never collides, whatever the parts hold', () => {
    expect(secretAad('a/b', 'c', 'd')).not.toBe(secretAad('a', 'b/c', 'd'));
    expect(secretAad('a', 'b', 'c/d')).not.toBe(secretAad('a', 'b/c', 'd'));
    const sealed = seal(key, 'hunter2', secretAad('c1', 'dbPassword', 'db/5432'));
    expect(open(key, sealed, secretAad('c1/dbPassword', 'db', '5432'))).toBeNull();
  });

  it('a value moved to another connection, key or endpoint opens to null', () => {
    const sealed = seal(key, 'hunter2', secretAad('c1', 'dbPassword', 'db:5432'));
    expect(open(key, sealed, secretAad('c2', 'dbPassword', 'db:5432'))).toBeNull();
    expect(open(key, sealed, secretAad('c1', 'sshPassword:0', 'db:5432'))).toBeNull();
    expect(open(key, sealed, secretAad('c1', 'dbPassword', 'evil:5432'))).toBeNull();
  });
});

describe('the passphrase', () => {
  it('a wrong passphrase fails the verifier', async () => {
    const encryption = newEncryption(key, salt);
    expect(encryption).toMatchObject({ kdf: 'scrypt', N: 131072, r: 8, p: 1, salt });
    expect(opensVerifier(key, encryption)).toBe(true);
    expect(opensVerifier(await deriveKey('correct horse battery stapler', salt), encryption)).toBe(false);
    // The verifier is bound to its salt: one copied into another manifest doesn't open.
    expect(opensVerifier(key, { ...encryption, salt: newSalt() })).toBe(false);
  }, 30_000);

  it('NFC and NFD forms of the same passphrase derive the same key', async () => {
    const nfc = await deriveKey('Pässwort über alles', salt);
    const nfd = await deriveKey('Pässwort über alles'.normalize('NFD'), salt);
    const aad = secretAad('c1', 'dbPassword', 'e');
    expect(open(nfd, seal(nfc, 'x', aad), aad)).toBe('x');
  }, 30_000);

  it('JSON.stringify of a SyncKey is "[sealed]"', () => {
    expect(JSON.stringify(key)).toBe('"[sealed]"');
    expect(JSON.stringify({ key })).toBe('{"key":"[sealed]"}');
  });
});

describe('secretsMac', () => {
  it('secretsMac is the same in any order, differs for one changed byte, and uses a key other than the sealing key', () => {
    const pairs: [string, string][] = [
      ['dbPassword', 'hunter2'],
      ['sshPassword:0', 'swordfish'],
    ];
    const mac = secretsMac(key, pairs);
    expect(secretsMac(key, [...pairs].reverse())).toBe(mac);
    expect(secretsMac(key, [['dbPassword', 'hunter3'], pairs[1]!])).not.toBe(mac);
    expect(mac).not.toContain('hunter2');
    // Not an HMAC under the passphrase or a plain hash: the subkey is HKDF's, never exported.
    const plain = createHmac('sha256', PASSPHRASE).update(JSON.stringify(pairs)).digest('base64url');
    expect(mac).not.toBe(plain);
    expect(secretsMac(key, [])).not.toBe(mac);
  });
});

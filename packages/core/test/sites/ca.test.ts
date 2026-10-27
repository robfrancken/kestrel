import { createHash, createPublicKey, generateKeyPairSync, KeyObject, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { verifyChain } from '@suite/egress/testing';
import { describe, expect, it, vi } from 'vitest';

import {
  createCa,
  issueLeaf,
  leafNames,
  siteCa,
  siteLeaves,
  type SiteCaDeps,
} from '#core/applets/sites/system/ca';
import { buildCertificate, pemToDer, splitPem, subjectName } from '#core/applets/sites/system/x509';
import { createMemoryStore } from '#core/store/memory';
import type { StoredSecret } from '#core/store/types';

// The local CA (sites Phase 3 plan §3.2.3, Q6, Review focus 3), proved by real TLS handshakes that trust only the
// root: a leaf for a site validates with the intermediate sent beside it; a leaf for a real domain fails even when the
// real intermediate signed it, because both CA certificates are limited to `test` and `localhost`. The root's private
// key is gone once it signed the intermediate, and the intermediate's is stored only as ciphertext.

const NOW = new Date('2026-10-27T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ca = createCa(NOW, 'Test local sites CA (dev@laptop)');

const trusts = (cert: { cert: string; key: string }, servername: string) =>
  verifyChain({ ca: ca.rootPem, chain: [cert.cert], key: cert.key, servername });

/** A leaf for any names, signed with the real intermediate's key, as a thief of that key could make. */
function forged(names: string[]): { cert: string; key: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const leaf = buildCertificate({
    profile: 'leaf',
    subject: null,
    issuer: subjectName(ca.intermediatePem),
    notBefore: new Date(Date.now() - DAY),
    notAfter: new Date(Date.now() + DAY),
    publicKey,
    issuerPublicKey: new X509Certificate(ca.intermediatePem).publicKey,
    signingKey: ca.intermediateKey,
    names,
  });
  return {
    cert: `${leaf}${ca.intermediatePem}`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

describe('the local CA, by TLS handshake', () => {
  // Leaves dated from now: the handshake checks validity against the real clock.
  const shop = issueLeaf(ca, leafNames('shop'), new Date());

  it('validates a leaf for a site, its branches and its .localhost name', async () => {
    for (const name of ['shop.test', 'feature-x.shop.test', 'shop.localhost', 'feature-x.shop.localhost'])
      expect(await trusts(shop, name), name).toBe(true);
    expect(await trusts(shop, 'blog.test')).toBe(false);
  });

  it('needs the intermediate beside the leaf: the root alone is trusted', async () => {
    const [leafOnly = ''] = splitPem(shop.cert);
    expect(await trusts({ cert: leafOnly, key: shop.key }, 'shop.test')).toBe(false);
  });

  it('refuses a leaf for a real domain even when the real intermediate signed it', async () => {
    expect(await trusts(forged(['example.com']), 'example.com')).toBe(false);
    expect(await trusts(forged(['bank.test.evil.com']), 'bank.test.evil.com')).toBe(false);
    // The same forger, inside the constraints, is trusted: the refusals above are the constraints at work.
    expect(await trusts(forged(['other.test']), 'other.test')).toBe(true);
  });

  it('refuses a leaf for an IP address, alone or beside a .test name, even when the real intermediate signed it', async () => {
    // DNS subtrees constrain only DNS names: both CA certificates also exclude every IPv4 and IPv6 address.
    expect(await trusts(forged(['8.8.8.8']), '8.8.8.8')).toBe(false);
    expect(await trusts(forged(['192.168.1.1']), '192.168.1.1')).toBe(false);
    expect(await trusts(forged(['2001:4860:4860::8888']), '2001:4860:4860::8888')).toBe(false);
    expect(await trusts(forged(['shop.test', '1.1.1.1']), 'shop.test')).toBe(false);
  });

  it('keeps no root private key: the intermediate’s is the only key it returns', () => {
    expect(Object.keys(ca).sort()).toEqual(['fingerprint', 'intermediateKey', 'intermediatePem', 'rootPem']);
    const keys = Object.values(ca).filter((value) => value instanceof KeyObject);
    expect(keys).toEqual([ca.intermediateKey]);
    const spki = (key: KeyObject) => key.export({ type: 'spki', format: 'der' }).toString('hex');
    expect(spki(createPublicKey(ca.intermediateKey))).toBe(
      spki(new X509Certificate(ca.intermediatePem).publicKey),
    );
    expect(spki(createPublicKey(ca.intermediateKey))).not.toBe(
      spki(new X509Certificate(ca.rootPem).publicKey),
    );
    expect(ca.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(ca.fingerprint).toBe(
      new X509Certificate(ca.rootPem).fingerprint256.replaceAll(':', '').toLowerCase(),
    );
  });
});

describe('siteCa: the stored CA', () => {
  function setup() {
    const store = createMemoryStore();
    const sealed: string[] = [];
    const deps: SiteCaDeps = {
      store,
      // A stand-in for main.secrets: the store must hold only what this returns.
      encrypt: vi.fn((plaintext: string): Promise<StoredSecret> => {
        sealed.push(plaintext);
        return Promise.resolve({ ciphertext: `sealed-${sealed.length - 1}`, backend: 'keychain' });
      }),
      decrypt: vi.fn(({ ciphertext }: StoredSecret) => {
        const plaintext = sealed[Number(ciphertext.replace('sealed-', ''))];
        return plaintext === undefined
          ? Promise.reject(new Error(`unknown ${ciphertext}`))
          : Promise.resolve(plaintext);
      }),
      now: () => NOW,
      subject: () => 'Test local sites CA (dev@laptop)',
    };
    return { store, deps, sealed, ca: siteCa(deps) };
  }

  it('makes the CA once, keeping the intermediate’s key only as ciphertext', async () => {
    const { store, sealed, ca: local } = setup();

    const [first, second] = await Promise.all([local.ensure(), local.ensure()]);

    expect(second).toEqual(first);
    expect(sealed).toHaveLength(1);
    const row = store.siteCa.get();
    expect(row?.intermediateKey).toEqual({ ciphertext: 'sealed-0', backend: 'keychain' });
    expect(row?.fingerprint).toBe(first.fingerprint);
    const stored = JSON.stringify(row);
    expect(stored).not.toContain('PRIVATE KEY');
    expect(stored).not.toContain(sealed[0]?.split('\n')[1] ?? 'unreachable');
  });

  it('gives the CA with its key decrypted, and nothing once it is destroyed', async () => {
    const { store, ca: local } = setup();
    expect(await local.current()).toBeNull();
    const info = await local.ensure();

    const runtime = await local.current();

    expect(runtime?.fingerprint).toBe(info.fingerprint);
    expect(runtime?.intermediateKey).toBeInstanceOf(KeyObject);
    const leaf = issueLeaf(runtime!, leafNames('shop'), new Date());
    expect(
      await verifyChain({ ca: info.rootPem, chain: [leaf.cert], key: leaf.key, servername: 'shop.test' }),
    ).toBe(true);
    await local.destroy();
    expect(store.siteCa.get()).toBeNull();
    expect(await local.current()).toBeNull();
  });

  it('keeps a CA made before its certificates named serverAuth, rather than make one to trust again', async () => {
    const { store, deps, ca: local } = setup();
    const fixture = (name: string) =>
      readFileSync(path.join(import.meta.dirname, 'fixtures', 'ca-before-eku', name), 'utf8');
    const rootPem = fixture('root.pem');
    const fingerprint = createHash('sha256').update(pemToDer(rootPem)).digest('hex');
    expect(new X509Certificate(rootPem).keyUsage).toBeUndefined();
    store.siteCa.set({
      rootPem,
      intermediatePem: fixture('intermediate.pem'),
      intermediateKey: await deps.encrypt(fixture('intermediate.key')),
      fingerprint,
      createdAt: '2026-10-01T00:00:00.000Z',
    });

    const info = await local.ensure();
    const leaf = issueLeaf((await local.current())!, leafNames('shop'), new Date());

    expect(info).toEqual({ fingerprint, rootPem, createdAt: '2026-10-01T00:00:00.000Z' });
    expect(
      await verifyChain({ ca: rootPem, chain: [leaf.cert], key: leaf.key, servername: 'shop.test' }),
    ).toBe(true);
  });

  it('says in fixed words when the key can’t be read, never with the ciphertext', async () => {
    const { store, ca: local } = setup();
    await local.ensure();
    const row = store.siteCa.get()!;
    store.siteCa.set({ ...row, intermediateKey: { ciphertext: 'sealed-99', backend: 'keychain' } });

    const error = await siteCa({ ...setup().deps, store })
      .current()
      .then(
        () => null,
        (caught: unknown) => caught as Error,
      );

    expect(error).toBeInstanceOf(Error);
    expect(error?.message).not.toContain('sealed-99');
  });
});

describe('siteLeaves: the router’s certificates', () => {
  it('issues one leaf per site slug, with the intermediate, and reuses it until it is 60 days old', async () => {
    let now = new Date();
    const runtime = { ...ca, rootPem: ca.rootPem, createdAt: NOW.toISOString() };
    const current = vi.fn(() => Promise.resolve(runtime));
    const leaves = siteLeaves({ current }, () => now);

    const first = await leaves.certs(['shop', 'blog', 'shop']);
    expect(first.map((cert) => cert.names)).toEqual([leafNames('blog'), leafNames('shop')]);
    expect(splitPem(first[0]?.cert ?? '')).toHaveLength(2);
    expect(await leaves.certs(['shop', 'blog'])).toEqual(first);

    now = new Date(now.getTime() + 61 * DAY);
    const renewed = await leaves.certs(['shop', 'blog']);
    expect(renewed.map((cert) => cert.cert)).not.toContain(first[0]?.cert);
  });

  it('gives none without a CA, and leaves out a slug no leaf can name', async () => {
    expect(await siteLeaves({ current: () => Promise.resolve(null) }).certs(['shop'])).toEqual([]);
    const runtime = { ...ca, createdAt: NOW.toISOString() };
    const certs = await siteLeaves({ current: () => Promise.resolve(runtime) }).certs([
      'shop',
      'Bad Slug',
      '',
      '-shop',
      'shop-',
    ]);
    expect(certs.map((cert) => cert.names[0])).toEqual(['shop.test']);
  });
});

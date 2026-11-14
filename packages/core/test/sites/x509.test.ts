import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { createCa, issueLeaf, leafNames } from '#core/applets/sites/system/ca';
import { splitPem } from '#core/applets/sites/system/x509';

// The local CA's three certificate shapes (sites Phase 3 plan §3.2.3), read back with Node's X509Certificate: a
// self-issued root, an intermediate it signed, and leaves the intermediate signs, all ECDSA P-256 with SHA-256, with
// the validities, constraints and names the plan fixes.

const NOW = new Date('2026-10-27T10:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const SUBJECT = `${brand.name} local sites CA (dev@laptop)`;

const ca = createCa(NOW, SUBJECT);
const root = new X509Certificate(ca.rootPem);
const intermediate = new X509Certificate(ca.intermediatePem);
const leaf = issueLeaf(ca, leafNames('shop'), NOW);
const [leafPem = '', ...rest] = splitPem(leaf.cert);
const leafCert = new X509Certificate(leafPem);

const SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

const tenYears = (from: Date): Date => {
  const to = new Date(from);
  to.setUTCFullYear(to.getUTCFullYear() + 10);
  return to;
};

function hasOpenssl(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('the local CA’s certificates', () => {
  it('makes a self-issued root CA, and an intermediate CA the root signed', () => {
    expect(root.ca).toBe(true);
    expect(root.subject).toBe(`CN=${SUBJECT}`);
    expect(root.issuer).toBe(root.subject);
    expect(root.checkIssued(root)).toBe(true);
    expect(root.verify(root.publicKey)).toBe(true);

    expect(intermediate.ca).toBe(true);
    expect(intermediate.subject).toBe(`CN=${brand.name} local sites`);
    expect(intermediate.checkIssued(root)).toBe(true);
    expect(intermediate.verify(root.publicKey)).toBe(true);
  });

  it('limits both CA certificates to serving TLS', () => {
    expect(root.keyUsage).toEqual([SERVER_AUTH]);
    expect(intermediate.keyUsage).toEqual([SERVER_AUTH]);
  });

  it('issues a leaf for exactly the names asked, signed by the intermediate, sent with it', () => {
    expect(leafCert.ca).toBe(false);
    expect(leafCert.subjectAltName).toBe(
      'DNS:shop.test, DNS:*.shop.test, DNS:shop.localhost, DNS:*.shop.localhost',
    );
    expect(leafCert.checkIssued(intermediate)).toBe(true);
    expect(leafCert.verify(intermediate.publicKey)).toBe(true);
    expect(leafCert.verify(root.publicKey)).toBe(false);
    expect(leafCert.keyUsage).toEqual([SERVER_AUTH]);
    // The chain a client needs, since it trusts only the root: the leaf, then the intermediate.
    expect(rest).toEqual([ca.intermediatePem.trim()]);
  });

  it('dates the CA for ten years and a leaf for 90 days, each from an hour ago', () => {
    const from = new Date(NOW.getTime() - HOUR);
    for (const cert of [root, intermediate]) {
      expect(new Date(cert.validFrom)).toEqual(from);
      expect(new Date(cert.validTo)).toEqual(tenYears(NOW));
    }
    expect(new Date(leafCert.validFrom)).toEqual(from);
    expect(new Date(leafCert.validTo)).toEqual(new Date(NOW.getTime() + 90 * DAY));
  });

  it('uses P-256 keys and a 16-byte serial with the top bit clear, different for each certificate', () => {
    const serials = [root, intermediate, leafCert].map((cert) => cert.serialNumber);
    for (const cert of [root, intermediate, leafCert])
      expect(cert.publicKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
    for (const serial of serials) {
      expect(serial).toMatch(/^[0-7][0-9A-F]{31}$/);
    }
    expect(new Set(serials).size).toBe(3);
  });

  it('refuses a leaf name outside .test and .localhost', () => {
    for (const names of [
      ['example.com'],
      ['bank.test.evil.com'],
      ['shop.test', 'localhost.evil'],
      ['*'],
      [],
      ['8.8.8.8'],
      ['-.test'],
      ['-shop.test'],
      ['shop-.test'],
      ['shop.-x.test'],
      [`${'a.'.repeat(125)}test`],
    ])
      expect(() => issueLeaf(ca, names, NOW), names.join(',')).toThrow();
  });

  it.skipIf(!hasOpenssl())('marks the constraints and key usages critical, as the plan’s table says', () => {
    const text = (pem: string) =>
      execFileSync('openssl', ['x509', '-noout', '-text'], { input: pem }).toString();
    const rootText = text(ca.rootPem);
    const intermediateText = text(ca.intermediatePem);
    const leafText = text(leafPem);

    for (const [body, pathlen] of [
      [rootText, '1'],
      [intermediateText, '0'],
    ] as const) {
      expect(body).toMatch(new RegExp(`X509v3 Basic Constraints: critical\\s+CA:TRUE, pathlen:${pathlen}`));
      expect(body).toMatch(/X509v3 Key Usage: critical\s+Certificate Sign, CRL Sign/);
      expect(body).toMatch(/X509v3 Name Constraints: critical\s+Permitted:\s+DNS:test\s+DNS:localhost/);
      expect(body).toMatch(/Excluded:\s+IP:0\.0\.0\.0\/0\.0\.0\.0\s+IP:[0:]+\/[0:]+\s/);
      expect(body).toMatch(/X509v3 Extended Key Usage:\s+TLS Web Server Authentication\n/);
      expect(body).toContain('X509v3 Subject Key Identifier');
      expect(body).toContain('ecdsa-with-SHA256');
    }
    expect(intermediateText).toContain('X509v3 Authority Key Identifier');
    expect(leafText).toMatch(/X509v3 Basic Constraints: critical\s+CA:FALSE/);
    expect(leafText).toMatch(/X509v3 Key Usage: critical\s+Digital Signature/);
    expect(leafText).toMatch(/X509v3 Extended Key Usage:\s+TLS Web Server Authentication/);
    expect(leafText).toContain('X509v3 Authority Key Identifier');
  });

  it.skipIf(!hasOpenssl())(
    'refuses a leaf for client auth or S/MIME against the root, even one the real intermediate signed',
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'suite-ca-eku-'));
      try {
        const file = (name: string, text: string) => {
          writeFileSync(path.join(dir, name), text);
          return path.join(dir, name);
        };
        const rootFile = file('root.pem', ca.rootPem);
        const intermediateFile = file('intermediate.pem', ca.intermediatePem);
        const intermediateKey = file(
          'intermediate.key',
          ca.intermediateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        );
        const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
        const leafKey = file('leaf.key', privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
        const request = path.join(dir, 'leaf.csr');
        execFileSync('openssl', ['req', '-new', '-key', leafKey, '-subj', '/', '-out', request]);
        /** Whether openssl accepts a leaf for `usage`, signed by the intermediate, for `purpose` with only the root trusted. */
        const verifies = (usage: string, purpose: string): boolean => {
          const extensions = file(
            `${usage}.cnf`,
            `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=${usage}\nsubjectAltName=critical,DNS:shop.test\n`,
          );
          const leaf = path.join(dir, `${usage}.pem`);
          execFileSync(
            'openssl',
            [
              ...['x509', '-req', '-in', request, '-days', '30', '-set_serial', '4242'],
              ...['-CA', intermediateFile, '-CAkey', intermediateKey, '-extfile', extensions, '-out', leaf],
            ],
            { stdio: 'ignore' },
          );
          const result = spawnSync('openssl', [
            ...['verify', '-CAfile', rootFile, '-untrusted', intermediateFile, '-purpose', purpose, leaf],
          ]);
          return result.status === 0;
        };

        expect(verifies('serverAuth', 'sslserver')).toBe(true);
        expect(verifies('clientAuth', 'sslclient')).toBe(false);
        expect(verifies('emailProtection', 'smimesign')).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

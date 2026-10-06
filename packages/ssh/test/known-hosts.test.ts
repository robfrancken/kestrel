import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fingerprintSha256, matchKnownHost, readOpenSshKnownHosts } from '../src';

// Fixtures generated with ssh-keygen: three throwaway public keys, and `ssh-keygen -H` hashing
// "db.example.com" (key K1) and "[db.example.com]:2222" (key K2).
const K1 = 'AAAAC3NzaC1lZDI1NTE5AAAAIPBxYHoBZZ18cNX5AS0uZu8go6W2ukBi2+6LKygujiub';
const K2 = 'AAAAC3NzaC1lZDI1NTE5AAAAIObrWKTOB6Dl/83DdLXxlF6mVjOxW4at/dPgPgWaw4Hj';
const K3 =
  'AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBN/oXPoHqcZ2S63O9SoJoH/2op67KlwT3H7iHy9Iw5CbtqK+wc2aYciLxHKYTWRSTInI8SHy5SIkJQELwkWHHOc=';
// A fourth key, only ever seen revoked.
const K4 = 'AAAAC3NzaC1lZDI1NTE5AAAAIEFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=';
const HASHED_DB = '|1|wRmOrMjAFpgJozEBLpzWnBj19cg=|q5KCqG1Q/V0fh4kwbwg3XLBatdI=';
const HASHED_DB_2222 = '|1|7w4bSbB7QwlT/bIFjQAca4Vppwc=|OPJ62r1oPc2j92Ef1PEkJYSew2M=';

const KNOWN_HOSTS = [
  '# a comment',
  '',
  `${HASHED_DB} ssh-ed25519 ${K1}`,
  `${HASHED_DB_2222} ssh-ed25519 ${K2}`,
  `alpha.example.com,beta.example.com,10.0.0.7 ssh-ed25519 ${K2} user@laptop`,
  `alpha.example.com ecdsa-sha2-nistp256 ${K3}`,
  `[gamma.example.com]:2200 ssh-ed25519 ${K1}`,
  `*.wild.example.com,!bad.wild.example.com ssh-ed25519 ${K1}`,
  `@revoked * ssh-ed25519 ${K3}`,
  `@revoked revoked.example.com ssh-ed25519 ${K4}`,
  `@cert-authority *.example.com ssh-ed25519 ${K2}`,
  'garbage-line-without-a-key',
  `\tUPPER.example.com   ssh-ed25519   ${K1}  `,
].join('\n');

let dir: string;
let file: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'suite-known-hosts-'));
  file = path.join(dir, 'known_hosts');
  writeFileSync(file, KNOWN_HOSTS);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('readOpenSshKnownHosts', () => {
  it('parses plain, hashed, port-qualified, multi-host and marked entries and skips the rest', async () => {
    const entries = await readOpenSshKnownHosts({ path: file });
    expect(entries).toEqual([
      { hosts: [HASHED_DB], hashed: true, keyType: 'ssh-ed25519', keyBase64: K1, marker: null },
      { hosts: [HASHED_DB_2222], hashed: true, keyType: 'ssh-ed25519', keyBase64: K2, marker: null },
      {
        hosts: ['alpha.example.com', 'beta.example.com', '10.0.0.7'],
        hashed: false,
        keyType: 'ssh-ed25519',
        keyBase64: K2,
        marker: null,
      },
      {
        hosts: ['alpha.example.com'],
        hashed: false,
        keyType: 'ecdsa-sha2-nistp256',
        keyBase64: K3,
        marker: null,
      },
      {
        hosts: ['[gamma.example.com]:2200'],
        hashed: false,
        keyType: 'ssh-ed25519',
        keyBase64: K1,
        marker: null,
      },
      {
        hosts: ['*.wild.example.com', '!bad.wild.example.com'],
        hashed: false,
        keyType: 'ssh-ed25519',
        keyBase64: K1,
        marker: null,
      },
      { hosts: ['*'], hashed: false, keyType: 'ssh-ed25519', keyBase64: K3, marker: '@revoked' },
      {
        hosts: ['revoked.example.com'],
        hashed: false,
        keyType: 'ssh-ed25519',
        keyBase64: K4,
        marker: '@revoked',
      },
      {
        hosts: ['*.example.com'],
        hashed: false,
        keyType: 'ssh-ed25519',
        keyBase64: K2,
        marker: '@cert-authority',
      },
      { hosts: ['UPPER.example.com'], hashed: false, keyType: 'ssh-ed25519', keyBase64: K1, marker: null },
    ]);
  });

  it('returns nothing for a missing file', async () => {
    await expect(readOpenSshKnownHosts({ path: path.join(dir, 'missing') })).resolves.toEqual([]);
  });
});

describe('matchKnownHost', () => {
  let entries: Awaited<ReturnType<typeof readOpenSshKnownHosts>>;
  beforeAll(async () => {
    entries = await readOpenSshKnownHosts({ path: file });
  });

  it('matches hashed hostnames, on port 22 and as [host]:port', () => {
    expect(matchKnownHost(entries, 'db.example.com', 22, 'ssh-ed25519', K1)).toBe('match');
    expect(matchKnownHost(entries, 'db.example.com', 22, 'ssh-ed25519', K2)).toBe('mismatch');
    expect(matchKnownHost(entries, 'db.example.com', 2222, 'ssh-ed25519', K2)).toBe('match');
    expect(matchKnownHost(entries, 'db.example.com', 2222, 'ssh-ed25519', K1)).toBe('mismatch');
    expect(matchKnownHost(entries, 'db.example.com', 2200, 'ssh-ed25519', K1)).toBe('unknown');
  });

  it('matches plain, multi-host and port-qualified entries', () => {
    expect(matchKnownHost(entries, 'beta.example.com', 22, 'ssh-ed25519', K2)).toBe('match');
    expect(matchKnownHost(entries, '10.0.0.7', 22, 'ssh-ed25519', K1)).toBe('mismatch');
    expect(matchKnownHost(entries, 'gamma.example.com', 2200, 'ssh-ed25519', K1)).toBe('match');
    expect(matchKnownHost(entries, 'gamma.example.com', 22, 'ssh-ed25519', K1)).toBe('unknown');
    expect(matchKnownHost(entries, 'upper.EXAMPLE.com', 22, 'ssh-ed25519', K1)).toBe('match');
  });

  it('handles several keys per host by key type', () => {
    expect(matchKnownHost(entries, 'alpha.example.com', 22, 'ssh-ed25519', K2)).toBe('match');
    expect(matchKnownHost(entries, 'alpha.example.com', 22, 'ecdsa-sha2-nistp256', K3)).toBe('revoked');
    expect(matchKnownHost(entries, 'alpha.example.com', 22, 'ssh-ed25519', K1)).toBe('mismatch');
    // A key type the file has no entry for is unknown, as in OpenSSH: the user is asked.
    expect(matchKnownHost(entries, 'alpha.example.com', 22, 'ssh-rsa', 'AAAAB3NzaC1yc2E=')).toBe('unknown');
  });

  it('applies wildcards and negations', () => {
    expect(matchKnownHost(entries, 'a.wild.example.com', 22, 'ssh-ed25519', K1)).toBe('match');
    expect(matchKnownHost(entries, 'bad.wild.example.com', 22, 'ssh-ed25519', K1)).toBe('unknown');
  });

  it('reports a revoked key whatever else the file says', () => {
    expect(matchKnownHost(entries, 'revoked.example.com', 22, 'ssh-ed25519', K4)).toBe('revoked');
    expect(matchKnownHost(entries, 'elsewhere.example.com', 22, 'ssh-ed25519', K4)).toBe('revoked');
    expect(matchKnownHost(entries, 'anything.at.all', 22, 'ecdsa-sha2-nistp256', K3)).toBe('revoked');
  });

  it('never trusts @cert-authority lines in v1', () => {
    expect(matchKnownHost(entries, 'new.example.com', 22, 'ssh-ed25519', K2)).toBe('unknown');
  });

  it('is unknown with no entries', () => {
    expect(matchKnownHost([], 'db.example.com', 22, 'ssh-ed25519', K1)).toBe('unknown');
  });
});

describe('fingerprintSha256', () => {
  it('prints SHA256: and unpadded base64, as ssh-keygen -l does', () => {
    expect(fingerprintSha256(K1)).toBe('SHA256:aTOMU4EO+70cQZGgpe1FLjgxK9ll7HvLo7WugJQoOUA');
    expect(fingerprintSha256(K3)).toBe('SHA256:Hpfc7QWHuC2fin7qOSlJMv3y1TQEv5Bk/vRFu1ZDNGk');
  });

  // The test environment's bastion host keys, when this machine has them, against ssh-keygen itself.
  const hostKeys = path.join(os.homedir(), '.suite-test-env', 'hostkeys', 'bastion-a');
  const files = ['ssh_host_ed25519_key.pub', 'ssh_host_rsa_key.pub'].map((name) => path.join(hostKeys, name));
  const haveKeygen = (() => {
    try {
      execFileSync('ssh-keygen', ['-?'], { stdio: 'ignore' });
      return true;
    } catch (error) {
      // ssh-keygen exits non-zero for -? but exists; ENOENT means it is missing.
      return (error as { code?: unknown }).code !== 'ENOENT';
    }
  })();

  it.skipIf(!haveKeygen || !files.every((name) => existsSync(name)))(
    'matches ssh-keygen -lf for the test environment host keys',
    () => {
      for (const name of files) {
        const keyBase64 = readFileSync(name, 'utf8').trim().split(/\s+/)[1] ?? '';
        const printed = execFileSync('ssh-keygen', ['-lf', name], { encoding: 'utf8' }).split(/\s+/)[1];
        expect(fingerprintSha256(keyBase64)).toBe(printed);
      }
    },
  );

  it('rejects text that is not base64', () => {
    expect(() => fingerprintSha256('not base64!')).toThrow();
  });
});

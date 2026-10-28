import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DEPLOY_SSH_FINGERPRINT_PATTERN } from '@suite/contracts';
import { afterAll, describe, expect, it } from 'vitest';

import { ciKeyPair, fingerprintOf } from '#core/applets/deploy/ci/keys';

// Deploy Phase 4 plan §3.6 (DEPLOY-43; review focus 6): the CI's key pair, made in the core's memory with node:crypto
// (ed25519), its private half in OpenSSH's own unencrypted `openssh-key-v1` format, which every OpenSSH client reads.
// The core never writes it anywhere; this test writes it to a temporary file of its own only to ask ssh-keygen.

const hasSshKeygen = spawnSync('ssh-keygen', ['-?']).error === undefined;
const dir = mkdtempSync(path.join(tmpdir(), 'suite-ci-keys-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the CI key pair', () => {
  it('is an ed25519 key with its comment, its public blob and its SHA256 fingerprint', () => {
    const pair = ciKeyPair('suite-ci-production');
    expect(pair.publicKey).toMatch(/^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$/);
    expect(pair.fingerprint).toMatch(DEPLOY_SSH_FINGERPRINT_PATTERN);
    expect(pair.fingerprint).toBe(fingerprintOf(pair.publicKey.split(' ')[1]!));
    expect(pair.privateKey.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----\n')).toBe(true);
    expect(pair.privateKey.endsWith('-----END OPENSSH PRIVATE KEY-----\n')).toBe(true);
    // Lines of at most 70 characters, as ssh-keygen writes them.
    expect(pair.privateKey.split('\n').every((line) => line.length <= 70)).toBe(true);
    expect(ciKeyPair('x').publicKey).not.toBe(pair.publicKey);
  });

  it.skipIf(!hasSshKeygen)('is read by OpenSSH’s own ssh-keygen, which derives the same public key', () => {
    const pair = ciKeyPair('suite-ci-production');
    const file = path.join(dir, 'id_ci');
    writeFileSync(file, pair.privateKey, { mode: 0o600 });
    const derived = execFileSync('ssh-keygen', ['-y', '-f', file], { encoding: 'utf8' }).trim();
    expect(derived.split(' ').slice(0, 2).join(' ')).toBe(pair.publicKey);
    const listed = execFileSync('ssh-keygen', ['-l', '-f', file], { encoding: 'utf8' });
    expect(listed).toContain(pair.fingerprint);
    expect(listed).toContain('suite-ci-production');
  });

  it('gives no fingerprint for a blob that isn’t base64', () => {
    expect(fingerprintOf('not base64!')).toBeNull();
  });
});

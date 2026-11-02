import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openSignedRegistry } from '../../packages/core/src/plugins/registry/signature';

// WP 5.2 PR 4 (plan §3.2, "Index tooling"): the maintainer's registry tool. keygen reads the passphrase only from the
// terminal (here stdin, which isn't a TTY) and refuses a short one or one given as an argument; sign wraps the input's
// exact text in registry.json; verify checks it against a keys.json; and nothing the tool prints holds the passphrase.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const script = path.join(root, 'scripts/plugin-registry.mjs');
const FIXTURES = path.join(root, 'test/plugins/fixtures');
const PASSPHRASE = 'correct horse battery staple, twice';

/** Runs the tool with `input` on stdin; answers its exit code and everything it printed. */
function run(args, input = '') {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, input, encoding: 'utf8' });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: result.stdout + result.stderr,
  };
}

let dir;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'plugin-registry-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Makes a key in `dir/keys`; answers its PEM path and the keys.json entry the tool printed. */
function keygen(passphrase = PASSPHRASE) {
  const out = path.join(dir, 'keys');
  const result = run(['keygen', out], `${passphrase}\n${passphrase}\n`);
  expect(result.status, result.output).toBe(0);
  expect(result.output).not.toContain(passphrase);
  const [pem] = readdirSync(out).filter((name) => name.endsWith('.pem'));
  const entry = JSON.parse(/\{[^{}]*"publicKey"[^{}]*\}/.exec(result.stdout)?.[0] ?? 'null');
  return { pem: path.join(out, pem), entry, output: result.output };
}

/** Writes a keys.json holding `entry` with `status`; answers its path. */
function keysFile(entry, status = 'active') {
  const file = path.join(dir, 'keys.json');
  writeFileSync(file, JSON.stringify([{ keyId: entry.keyId, publicKey: entry.publicKey, status }]));
  return file;
}

/** Copies the fixture list into `dir` (with odd spacing, so a re-serialised copy would differ) and signs it. */
function signFixture(pem) {
  const text = `${readFileSync(path.join(FIXTURES, 'index.json'), 'utf8')}  \n`;
  const index = path.join(dir, 'index.json');
  writeFileSync(index, text);
  const result = run(['sign', index, '--key', pem], `${PASSPHRASE}\n`);
  expect(result.status, result.output).toBe(0);
  expect(result.output).not.toContain(PASSPHRASE);
  return { text, registry: path.join(dir, 'registry.json') };
}

describe('keygen', () => {
  it('writes an encrypted PKCS#8 key only its owner can read, and prints the public key and keyId', () => {
    const { pem, entry } = keygen();
    const text = readFileSync(pem, 'utf8');
    expect(text).toMatch(/^-----BEGIN ENCRYPTED PRIVATE KEY-----/);
    if (process.platform !== 'win32') expect(statSync(pem).mode & 0o777).toBe(0o600);
    expect(entry.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(Buffer.from(entry.publicKey, 'base64')).toHaveLength(32);
  });

  it('refuses a passphrase given as an argument, without printing it', () => {
    for (const args of [
      ['keygen', path.join(dir, 'keys'), '--passphrase', PASSPHRASE],
      ['keygen', path.join(dir, 'keys'), `--passphrase=${PASSPHRASE}`],
      ['keygen', path.join(dir, 'keys'), PASSPHRASE],
    ]) {
      const result = run(args, `${PASSPHRASE}\n${PASSPHRASE}\n`);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/terminal/);
      expect(result.output).not.toContain(PASSPHRASE);
    }
    expect(() => readdirSync(path.join(dir, 'keys'))).toThrow();
  });

  it('refuses a passphrase under 20 characters', () => {
    const short = 'nineteen characters';
    expect(short).toHaveLength(19);
    const result = run(['keygen', path.join(dir, 'keys')], `${short}\n${short}\n`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/20 characters/);
    expect(result.output).not.toContain(short);
  });

  it('refuses a confirmation that doesn’t match', () => {
    const result = run(['keygen', path.join(dir, 'keys')], `${PASSPHRASE}\n${PASSPHRASE}!\n`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/match/);
  });
});

describe('sign and verify', () => {
  it('writes registry.json beside the list, carrying its exact text, and verify accepts it', () => {
    const { pem, entry } = keygen();
    const { text, registry } = signFixture(pem);
    const outer = JSON.parse(readFileSync(registry, 'utf8'));
    expect(Object.keys(outer).sort()).toEqual(['format', 'index', 'keyId', 'signature']);
    expect(outer).toMatchObject({ format: 1, keyId: entry.keyId, index: text });

    const keys = keysFile(entry);
    const result = run(['verify', registry, '--keys', keys]);
    expect(result.status, result.output).toBe(0);
    expect(result.stdout).toContain(entry.keyId);
  });

  it('makes a file the core’s own openSignedRegistry accepts', () => {
    const { pem, entry } = keygen();
    const { text, registry } = signFixture(pem);
    const opened = openSignedRegistry(readFileSync(registry), [{ ...entry, status: 'active' }], {
      cached: false,
    });
    expect(opened).toEqual({ keyId: entry.keyId, indexText: text });
  });

  it('refuses one changed byte of the list or of the signature', () => {
    const { pem, entry } = keygen();
    const { registry } = signFixture(pem);
    const keys = keysFile(entry);
    const outer = JSON.parse(readFileSync(registry, 'utf8'));

    writeFileSync(
      registry,
      JSON.stringify({ ...outer, index: outer.index.replace('"sequence": 7', '"sequence": 8') }),
    );
    let result = run(['verify', registry, '--keys', keys]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/signatureInvalid/);

    const signature = Buffer.from(outer.signature, 'base64');
    signature[0] ^= 1;
    writeFileSync(registry, JSON.stringify({ ...outer, signature: signature.toString('base64') }));
    result = run(['verify', registry, '--keys', keys]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/signatureInvalid/);
  });

  it('refuses a key keys.json doesn’t know, a retired or revoked key, and an envelope with another field', () => {
    const { pem, entry } = keygen();
    const { registry } = signFixture(pem);
    const verify = (keys) => run(['verify', registry, '--keys', keys]);

    writeFileSync(path.join(dir, 'empty.json'), '[]');
    expect(verify(path.join(dir, 'empty.json')).stderr).toMatch(/unknownKey/);
    expect(verify(keysFile(entry, 'retired')).stderr).toMatch(/keyRetired/);
    expect(verify(keysFile(entry, 'revoked')).stderr).toMatch(/keyRevoked/);
    expect(verify(keysFile(entry, 'next')).status).toBe(0);

    const outer = JSON.parse(readFileSync(registry, 'utf8'));
    writeFileSync(registry, JSON.stringify({ ...outer, note: 'extra' }));
    const result = verify(keysFile(entry));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/invalid/);
  });

  it('refuses a keys.json the core would refuse, and an index with a lone surrogate (review of #506, 1 and 4)', () => {
    const { pem, entry } = keygen();
    const { registry } = signFixture(pem);
    const verify = (keys) => run(['verify', registry, '--keys', keys]);
    const typo = verify(keysFile(entry, 'Active'));
    expect(typo.status).not.toBe(0);
    expect(typo.stderr).toMatch(/keys/);
    const wrongId = path.join(dir, 'wrong-id.json');
    writeFileSync(wrongId, JSON.stringify([{ ...entry, keyId: '0123456789abcdef', status: 'active' }]));
    expect(verify(wrongId).status).not.toBe(0);

    const outer = JSON.parse(readFileSync(registry, 'utf8'));
    writeFileSync(registry, JSON.stringify({ ...outer, index: `${outer.index}\ud800` }));
    const lone = verify(keysFile(entry));
    expect(lone.status).not.toBe(0);
    expect(lone.stderr).toMatch(/invalid/);
  });

  it('refuses a wrong passphrase without printing either one', () => {
    const { pem } = keygen();
    const index = path.join(dir, 'index.json');
    writeFileSync(index, readFileSync(path.join(FIXTURES, 'index.json')));
    const wrong = 'not the passphrase, but long enough';
    const result = run(['sign', index, '--key', pem], `${wrong}\n`);
    expect(result.status).not.toBe(0);
    expect(result.output).not.toContain(wrong);
    expect(result.output).not.toContain(PASSPHRASE);
    expect(() => statSync(path.join(dir, 'registry.json'))).toThrow();
  });
});

describe('check', () => {
  // Each run starts Vitest on test/plugins/vitest.config.ts, so the core's own schema decides.
  it('passes the fixture list', { timeout: 60_000 }, () => {
    const result = run(['check', path.join(FIXTURES, 'index.json')]);
    expect(result.status, result.output).toBe(0);
  });

  it('fails a list with an artifact on another repository, naming the rule', { timeout: 60_000 }, () => {
    const result = run(['check', path.join(FIXTURES, 'other-repository.json')]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('the artifact is in another repository');
  });
});

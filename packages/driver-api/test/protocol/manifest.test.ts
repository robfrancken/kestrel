import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DriverManifestSchema, MANIFEST_FILE_NAME, type DriverManifest } from '#driver-api/protocol';

// The manifest, suite-driver.json (WP 5.1 §3.1.2): read from the user's data folder, so every field is untrusted.

const manifest = JSON.parse(
  readFileSync(join(import.meta.dirname, 'examples', 'manifest.json'), 'utf8'),
) as DriverManifest;
const [engine] = manifest.engines;
if (!engine) throw new Error('The example manifest has no engine');

const withBinary = (path: string, sha256 = 'a'.repeat(64)) => ({
  ...manifest,
  binaries: { 'darwin-arm64': { path, sha256 } },
});
const withInfo = (info: Record<string, unknown>) => ({
  ...manifest,
  engines: [{ ...engine, info: { ...engine.info, ...info } }],
});
const withCapabilities = (capabilities: Record<string, unknown>) =>
  withInfo({ capabilities: { ...engine.info.capabilities, ...capabilities } });
const withFields = (fields: unknown[]) => withInfo({ fields });
const ok = (value: unknown): boolean => DriverManifestSchema.safeParse(value).success;

describe('DriverManifestSchema', () => {
  it('is read from suite-driver.json', () => {
    expect(MANIFEST_FILE_NAME).toBe('suite-driver.json');
  });

  it('accepts the example manifest', () => {
    expect(DriverManifestSchema.safeParse(manifest).error).toBeUndefined();
  });

  it.each(['../x', '/abs', 'C:\\x', 'C:/x', 'a/../../b', 'bin\\driver', 'a//b', './x', ''])(
    'refuses the binary path %j',
    (path) => {
      expect(ok(withBinary(path))).toBe(false);
    },
  );

  it('takes a relative binary path inside the folder', () => {
    expect(ok(withBinary('bin/csv-driver'))).toBe(true);
  });

  it('refuses an upper-case SHA-256, and a manifest with no binary', () => {
    expect(ok(withBinary('bin/x', 'A'.repeat(64)))).toBe(false);
    expect(ok({ ...manifest, binaries: {} })).toBe(false);
  });

  it('refuses a reserved engine id, and a driver id that is one', () => {
    expect(ok(withInfo({ engine: 'postgres' }))).toBe(false);
    expect(ok({ ...manifest, id: 'sqlite' })).toBe(false);
  });

  it('refuses backup programs, security capabilities and features outside protocol 1.0', () => {
    expect(ok(withCapabilities({ backup: { kind: 'external', dump: ['sh'], restore: ['sh'] } }))).toBe(false);
    expect(ok(withCapabilities({ backup: { kind: 'builtin' } }))).toBe(false);
    expect(ok(withCapabilities({ features: ['killProcess'] }))).toBe(false);
    expect(ok(withCapabilities({ features: ['securityDdl'] }))).toBe(false);
    expect(ok(withCapabilities({ security: { levels: [] } }))).toBe(false);
    expect(ok(withCapabilities({ identifierMaxLength: 1025 }))).toBe(false);
    expect(ok(withCapabilities({ objectKinds: ['table', 'table'] }))).toBe(false);
    expect(ok(withCapabilities({ features: ['explainPlan', 'privileges'] }))).toBe(true);
  });

  it('refuses more than 8 engines, and two engines with one id', () => {
    expect(ok({ ...manifest, engines: Array.from({ length: 9 }, () => engine) })).toBe(false);
    expect(ok({ ...manifest, engines: [engine, engine] })).toBe(false);
  });

  it('bounds every text', () => {
    const field = { key: 'file', label: 'x'.repeat(1025), kind: 'file', required: true, group: 'main' };
    expect(ok(withFields([field]))).toBe(false);
    expect(ok(withInfo({ displayName: 'x'.repeat(65) }))).toBe(false);
    expect(ok({ ...manifest, description: 'x'.repeat(501) })).toBe(false);
    expect(ok(withInfo({ urlSchemes: ['a', 'b', 'c', 'd', 'e'] }))).toBe(false);
    expect(ok(withInfo({ fileExtensions: ['CSV'] }))).toBe(false);
  });

  it('refuses a repository that is not https, and a version that is not semver', () => {
    expect(ok({ ...manifest, repository: 'http://example.com/x' })).toBe(false);
    expect(ok({ ...manifest, version: '1.0' })).toBe(false);
  });

  it('takes a protocol of another major, so discovery can list the driver unavailable', () => {
    expect(ok({ ...manifest, protocol: '2.0' })).toBe(true);
    expect(ok({ ...manifest, protocol: 'one' })).toBe(false);
  });

  describe('secret fields', () => {
    const field = (key: string, kind = 'text') => ({ key, label: key, kind, required: false, group: 'main' });

    it('takes one password field, on the key password', () => {
      expect(ok(withFields([field('password', 'password')]))).toBe(true);
      expect(ok(withFields([field('password', 'password'), field('password', 'password')]))).toBe(false);
      expect(ok(withFields([field('options.token', 'password')]))).toBe(false);
    });

    it('refuses an option whose name says it holds a secret', () => {
      for (const key of ['options.token', 'options.apiKey', 'options.secret'])
        expect(ok(withFields([field(key)])), key).toBe(false);
      expect(ok(withFields([field('options.mode')]))).toBe(true);
    });

    it('refuses the secret option names isSecretKeyName misses: pwd, sslkey and connectionString', () => {
      for (const key of [
        'options.pwd',
        'options.PWD',
        'options.sslkey',
        'options.ssl_key',
        'options.connectionString',
      ])
        expect(ok(withFields([field(key)])), key).toBe(false);
      expect(ok(withFields([field('options.sslmode')]))).toBe(true);
    });

    it('refuses an option key outside the pattern, and a key used twice', () => {
      expect(ok(withFields([field('options.')]))).toBe(false);
      expect(ok(withFields([field('options.a b')]))).toBe(false);
      expect(ok(withFields([field('options.mode'), field('options.mode')]))).toBe(false);
    });
  });

  it('needs an explain prefix where the engine says it can explain', () => {
    const explaining = withCapabilities({ explain: true });
    const [first] = explaining.engines;
    if (!first) throw new Error('no engine');
    expect(
      ok({ ...explaining, engines: [{ ...first, profile: { ...first.profile, explainPrefix: null } }] }),
    ).toBe(false);
  });
});

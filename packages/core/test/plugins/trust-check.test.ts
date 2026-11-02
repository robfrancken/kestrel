import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { PluginClaims } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { currentPlatform, discoverExternalDrivers } from '#core/external-drivers/discovery';
import { claimsOf, trustHash } from '#core/plugins/claims';
import type { RegistryKey } from '#core/plugins/registry';
import { trustOf } from '#core/plugins/trust-check';
import { createMemoryStore } from '#core/store/memory';
import type { PluginInstallRecord } from '#core/store/types';
import { installFakeDriver } from '../external-drivers/fixtures/install-fake';

// WP 5.2 PR 7 (plan §3.4, §3.6): what a driver claims, the trust prompt's hash, and which installed versions may run.
// A version runs only with an install record for its id, version and manifest bytes, not revoked, and (from the
// registry) recorded under a key this release still vouches for: a retired key keeps its installs trusted.

const KEYS: RegistryKey[] = [
  { keyId: 'aaaaaaaaaaaaaaaa', publicKey: 'x', status: 'active' },
  { keyId: 'bbbbbbbbbbbbbbbb', publicKey: 'y', status: 'retired' },
  { keyId: 'cccccccccccccccc', publicKey: 'z', status: 'revoked' },
];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-trust-'));
  dirs.push(dir);
  return dir;
};

const record = (patch: Partial<PluginInstallRecord> = {}): PluginInstallRecord => ({
  driverId: 'fake-driver',
  version: '0.1.0',
  manifestSha256: 'm'.repeat(64),
  archiveSha256: 'a'.repeat(64),
  source: 'registry',
  keyId: 'aaaaaaaaaaaaaaaa',
  publisher: null,
  claims: {
    engines: [{ engine: 'fake', displayName: 'Fake' }],
    urlSchemes: [],
    fileExtensions: [],
    features: [],
  },
  installedAt: '2026-11-03T00:00:00.000Z',
  ...patch,
});

function trust(
  records: PluginInstallRecord[],
  revoked: { id: string; versions: '*' | string[]; reason: string }[] = [],
) {
  const store = createMemoryStore();
  for (const r of records) store.pluginInstalls.put(r);
  const registry = {
    current: () =>
      ({
        index: { revoked: revoked.map((r) => ({ ...r, revokedAt: '2026-11-01T00:00:00.000Z' })) },
      }) as never,
  };
  return trustOf({ records: store.pluginInstalls, registry, keys: KEYS });
}
const candidate = { id: 'fake-driver', version: '0.1.0', manifestSha256: 'm'.repeat(64) };

describe('claimsOf and trustHash', () => {
  it('collects the engines, sorted links, files and features of a manifest', async () => {
    const { manifest } = await installFakeDriver(temp());
    expect(claimsOf(manifest)).toEqual({
      engines: manifest.engines.map((e) => ({ engine: e.info.engine, displayName: e.info.displayName })),
      urlSchemes: [...new Set(manifest.engines.flatMap((e) => e.info.urlSchemes))].sort(),
      fileExtensions: [...new Set(manifest.engines.flatMap((e) => e.info.fileExtensions))].sort(),
      features: [...new Set(manifest.engines.flatMap((e) => e.info.capabilities.features ?? []))].sort(),
    });
  });

  it('changes with the publisher, the source and any claim, and not with the claims’ order', () => {
    const claims: PluginClaims = {
      engines: [
        { engine: 'csv', displayName: 'CSV' },
        { engine: 'tsv', displayName: 'TSV' },
      ],
      urlSchemes: ['csv'],
      fileExtensions: ['csv'],
      features: ['explainPlan', 'locks'],
    };
    const base = trustHash('csv-files', 'gh:1', claims);
    expect(
      trustHash('csv-files', 'gh:1', {
        ...claims,
        engines: [...claims.engines].reverse(),
        features: ['locks', 'explainPlan'],
      }),
    ).toBe(base);
    for (const other of [
      trustHash('csv-files', 'gh:2', claims),
      trustHash('csv-files', 'file:abc', claims),
      trustHash('other', 'gh:1', claims),
      trustHash('csv-files', 'gh:1', { ...claims, urlSchemes: ['csv', 'csvs'] }),
      trustHash('csv-files', 'gh:1', { ...claims, features: ['explainPlan'] }),
      trustHash('csv-files', 'gh:1', {
        ...claims,
        engines: [{ engine: 'csv', displayName: 'Comma' }, claims.engines[1]!],
      }),
    ])
      expect(other).not.toBe(base);
  });
});

describe('trustOf', () => {
  it('trusts a recorded version only for the same manifest bytes', () => {
    expect(trust([record()])(candidate)).toEqual({ ok: true });
    expect(trust([record({ manifestSha256: 'n'.repeat(64) })])(candidate)).toMatchObject({
      ok: false,
      reason: 'untrusted',
    });
  });

  it('a hand-copied folder with no record is untrusted, with how to install it', () => {
    expect(trust([])(candidate)).toEqual({
      ok: false,
      reason: 'untrusted',
      message:
        'This driver was copied in by hand, not installed through Drivers. Install it from Drivers or a .suitedriver file.',
    });
  });

  it('a revoked version is revoked, with the registry’s reason', () => {
    expect(
      trust(
        [record()],
        [{ id: 'fake-driver', versions: ['0.1.0'], reason: 'It leaks passwords.' }],
      )(candidate),
    ).toEqual({
      ok: false,
      reason: 'revoked',
      message: 'It leaks passwords.',
    });
    expect(
      trust([record()], [{ id: 'fake-driver', versions: '*', reason: 'Gone.' }])(candidate),
    ).toMatchObject({ reason: 'revoked' });
    expect(trust([record()], [{ id: 'fake-driver', versions: ['0.2.0'], reason: 'x' }])(candidate)).toEqual({
      ok: true,
    });
  });

  it('a registry install recorded under a revoked or unknown key is untrusted; a retired key still vouches', () => {
    expect(trust([record({ keyId: 'cccccccccccccccc' })])(candidate)).toMatchObject({
      ok: false,
      reason: 'untrusted',
    });
    expect(trust([record({ keyId: 'dddddddddddddddd' })])(candidate)).toMatchObject({
      ok: false,
      reason: 'untrusted',
    });
    expect(trust([record({ keyId: 'bbbbbbbbbbbbbbbb' })])(candidate)).toEqual({ ok: true });
    expect(trust([record({ source: 'file', keyId: null })])(candidate)).toEqual({ ok: true });
  });
});

describe('discovery with trust', () => {
  const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
  const discover = (
    dataDir: string,
    trusted: (c: { id: string; version: string; manifestSha256: string }) => boolean,
  ) =>
    discoverExternalDrivers({
      driversDir: path.join(dataDir, 'drivers'),
      platform: currentPlatform(),
      builtins: [],
      logger: {
        warn: () => undefined,
        info: () => undefined,
        error: () => undefined,
        debug: () => undefined,
      },
      trust: (c) =>
        trusted(c) ? { ok: true } : { ok: false, reason: 'untrusted', message: 'not installed' },
    });

  it('lists an untrusted version unavailable with its verdict, and never offers to launch it', async () => {
    const dataDir = temp();
    await installFakeDriver(dataDir);
    const [found] = discover(dataDir, () => false);
    expect(found).toMatchObject({
      launch: null,
      unavailable: { reason: 'untrusted', message: 'not installed' },
    });
  });

  it('chooses the highest trusted version, by its manifest’s SHA-256', async () => {
    const dataDir = temp();
    const older = await installFakeDriver(dataDir, { version: '0.1.0' });
    await installFakeDriver(dataDir, { version: '0.2.0' });
    const olderSha = sha(path.join(older.dir, 'suite-driver.json'));
    const [found] = discover(dataDir, (c) => c.version === '0.1.0' && c.manifestSha256 === olderSha);
    expect(found).toMatchObject({ manifest: { version: '0.1.0' }, unavailable: null });
    expect(found?.manifestSha256).toBe(olderSha);
  });

  it('without trust, behaves as 5.1 did', async () => {
    const dataDir = temp();
    await installFakeDriver(dataDir);
    const [found] = discoverExternalDrivers({
      driversDir: path.join(dataDir, 'drivers'),
      platform: currentPlatform(),
      builtins: [],
      logger: {
        warn: () => undefined,
        info: () => undefined,
        error: () => undefined,
        debug: () => undefined,
      },
    });
    expect(found).toMatchObject({ unavailable: null });
    expect(found?.launch).not.toBeNull();
  });
});

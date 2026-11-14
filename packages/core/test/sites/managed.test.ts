import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ManagedProgress, ManagedRuntimeKind, Site } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';
import { afterEach, describe, expect, it } from 'vitest';

import type { SiteFacts } from '#core/applets/sites/detect';
import { createManagedService, installFromRung, type ManagedDeps } from '#core/applets/sites/managed';
import { claimRuntime } from '#core/runtimes';
import { phpSatisfies } from '#core/runtimes/constraints';
import { InstallError, MANIFEST, writeMarker, type ManifestEntry } from '#core/runtimes/managed';
import { runtimeDir } from '#core/runtimes/managed/layout';
import { silentLogger } from '#core/server/logger';

// WP 13.15b (sites Phase 3 plan §3.1.3; SITES-15): sites.managed.* over PR 2's installer. list joins this OS and CPU's
// manifest entries with what is installed, an update when a newer patch of an installed line exists, the disk it
// takes (a walk that never follows links) and whether something running uses it. install names only a kind and a
// version, runs at most two at once, and reports progress at most four times a second; cancel stops it; remove
// refuses a runtime in use. The shipped manifest's entries are pinned, https, and name their own hosts.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const entry = (
  kind: ManagedRuntimeKind,
  version: string,
  patch: Partial<ManifestEntry> = {},
): ManifestEntry => ({
  kind,
  version,
  line: kind === 'php' ? version.split('.').slice(0, 2).join('.') : version.split('.')[0]!,
  os: 'darwin',
  arch: 'arm64',
  url: `https://dl.static-php.dev/static-php-cli/common/php-${version}-cli-macos-aarch64.tar.gz`,
  hosts: ['dl.static-php.dev', 'static-php-cli.fra1.digitaloceanspaces.com'],
  size: 14_000_000,
  sha256: 'b'.repeat(64),
  archive: 'tar.gz',
  strip: 0,
  bin: 'php',
  unpackedMax: 80_000_000,
  licence: 'PHP-3.01',
  upstream: { checksums: null, signature: null },
  ...patch,
});

const MANIFEST_HERE: ManifestEntry[] = [
  entry('php', '8.4.22'),
  entry('php', '8.4.23'),
  entry('php', '8.5.8'),
  entry('php', '8.4.23', { os: 'linux', arch: 'x64' }),
];

/** Writes an installed runtime the way the installer leaves one. */
async function installed(
  dataDir: string,
  kind: ManagedRuntimeKind,
  version: string,
  bytes = 1000,
): Promise<string> {
  const dir = runtimeDir(dataDir, kind, version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'php'), Buffer.alloc(bytes));
  await writeMarker(dir, {
    sha256: 'b'.repeat(64),
    size: 14_000_000,
    bin: 'php',
    installedAt: new Date().toISOString(),
  });
  return dir;
}

function setup(patch: Partial<ManagedDeps> = {}) {
  const dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-managed-')));
  dirs.push(dataDir);
  const events: ManagedProgress[] = [];
  let clock = 0;
  let changed = 0;
  const deps: ManagedDeps = {
    dataDir,
    gate: {} as EgressGate,
    events: { broadcast: (_event, payload) => events.push(payload as ManagedProgress) },
    logger: silentLogger,
    platform: 'darwin',
    arch: 'arm64',
    manifest: MANIFEST_HERE,
    inUse: () => Promise.resolve(false),
    changed: () => {
      changed += 1;
    },
    now: () => clock,
    install: (manifestEntry, installDeps) =>
      installed(installDeps.dataDir, manifestEntry.kind, manifestEntry.version).then((dir) => ({
        kind: manifestEntry.kind,
        version: manifestEntry.version,
        path: dir,
        bin: path.join(dir, manifestEntry.bin),
      })),
    ...patch,
  };
  return {
    dataDir,
    events,
    service: createManagedService(deps),
    tick: (ms: number) => {
      clock += ms;
    },
    changes: () => changed,
  };
}

const until = async (check: () => boolean): Promise<void> => {
  for (let n = 0; n < 200 && !check(); n += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!check()) throw new Error('timed out');
};

describe('list', () => {
  it('joins this computer’s manifest entries with what is installed, and reports a newer patch', async () => {
    const { dataDir, service } = setup();
    await installed(dataDir, 'php', '8.4.22', 4096);
    const rows = await service.list();
    expect(rows.map((r) => [r.version, r.state, r.update])).toEqual([
      ['8.4.22', 'installed', '8.4.23'],
      ['8.4.23', 'available', null],
      ['8.5.8', 'available', null],
    ]);
    expect(rows[0]).toMatchObject({
      kind: 'php',
      line: '8.4',
      size: 14_000_000,
      host: 'dl.static-php.dev',
      licence: 'PHP-3.01',
      inUse: false,
    });
    expect(rows[0]?.diskBytes).toBeGreaterThanOrEqual(4096);
    expect(rows[1]?.diskBytes).toBeNull();
  });

  it('counts a runtime’s own files only: a link out of its folder isn’t followed', async () => {
    const { dataDir, service } = setup();
    const dir = await installed(dataDir, 'php', '8.4.23', 1000);
    const outside = path.join(dataDir, 'big.bin');
    writeFileSync(outside, Buffer.alloc(5_000_000));
    symlinkSync(outside, path.join(dir, 'link'));
    symlinkSync(dataDir, path.join(dir, 'loop'));
    const row = (await service.list()).find((r) => r.version === '8.4.23');
    expect(row?.diskBytes).toBeGreaterThanOrEqual(1000);
    expect(row?.diskBytes).toBeLessThan(5_000_000);
  });

  it('says a runtime is in use when something running uses its folder', async () => {
    const asked: string[] = [];
    const { dataDir, service } = setup({
      inUse: (dir) => {
        asked.push(dir);
        return Promise.resolve(true);
      },
    });
    const dir = await installed(dataDir, 'php', '8.5.8');
    const row = (await service.list()).find((r) => r.version === '8.5.8');
    expect(row?.inUse).toBe(true);
    expect(asked).toEqual([dir]);
  });

  it('keeps listing a runtime the manifest no longer has, so it can be removed', async () => {
    const { dataDir, service } = setup();
    await installed(dataDir, 'php', '8.3.20');
    const row = (await service.list()).find((r) => r.version === '8.3.20');
    expect(row).toMatchObject({ state: 'installed', line: '8.3', host: 'dl.static-php.dev', update: null });
  });
});

describe('install', () => {
  it('installs a manifest entry and says so, then the runtimes are read again', async () => {
    const harness = setup();
    const { installId } = await harness.service.install('php', '8.5.8');
    expect(installId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    await until(() => harness.events.some((e) => e.state === 'done'));
    expect(harness.events.at(-1)).toMatchObject({ installId, kind: 'php', version: '8.5.8', state: 'done' });
    expect(harness.changes()).toBe(1);
    expect((await harness.service.list()).find((r) => r.version === '8.5.8')?.state).toBe('installed');
  });

  it('refuses a build this computer has no entry for, and one installed already', async () => {
    const { dataDir, service } = setup();
    await expect(service.install('node', '24.22.1')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notAvailableHere' },
    });
    await installed(dataDir, 'php', '8.4.23');
    await expect(service.install('php', '8.4.23')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('runs at most two at once, and one install of a runtime at a time', async () => {
    const releases: Array<() => void> = [];
    const { service } = setup({
      install: (manifestEntry) =>
        new Promise((resolve) =>
          releases.push(() =>
            resolve({ kind: 'php', version: manifestEntry.version, path: '/x', bin: '/x/php' }),
          ),
        ),
    });
    await service.install('php', '8.4.22');
    await expect(service.install('php', '8.4.22')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await service.install('php', '8.4.23');
    await expect(service.install('php', '8.5.8')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect((await service.list()).filter((r) => r.state === 'installing')).toHaveLength(2);
    for (const release of releases) release();
  });

  it('reports progress at most four times a second, and every change of step', async () => {
    let tick: (ms: number) => void = () => undefined;
    const harness = setup({
      install: (manifestEntry, installDeps) => {
        for (let n = 1; n <= 200; n += 1) {
          tick(5); // a second in all
          installDeps.onProgress({ step: 'download', received: n * 1000, total: manifestEntry.size });
        }
        installDeps.onProgress({ step: 'verify', received: manifestEntry.size, total: manifestEntry.size });
        return Promise.resolve({ kind: 'php', version: manifestEntry.version, path: '/x', bin: '/x/php' });
      },
    });
    tick = harness.tick;
    await harness.service.install('php', '8.5.8');
    await until(() => harness.events.some((e) => e.state === 'done'));
    const downloads = harness.events.filter((e) => e.step === 'download' && e.state === 'running');
    expect(downloads.length).toBeLessThanOrEqual(5);
    expect(downloads.length).toBeGreaterThanOrEqual(4);
    expect(harness.events.some((e) => e.step === 'verify' && e.state === 'running')).toBe(true);
  });

  it('a failure says why, in the contract’s words', async () => {
    const harness = setup({
      install: () =>
        Promise.reject(new InstallError('checksumMismatch', 'The download isn’t the pinned one')),
    });
    const { installId } = await harness.service.install('php', '8.5.8');
    await until(() => harness.events.some((e) => e.state === 'failed'));
    expect(harness.events.at(-1)).toMatchObject({ installId, state: 'failed', problem: 'checksumMismatch' });
    expect(harness.changes()).toBe(0);
  });

  it('cancel stops it, and says so', async () => {
    const harness = setup({
      install: (_entry, installDeps) =>
        new Promise((_resolve, reject) =>
          installDeps.signal.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    });
    const { installId } = await harness.service.install('php', '8.5.8');
    harness.service.cancel(installId);
    await until(() => harness.events.some((e) => e.state === 'cancelled'));
    expect(harness.events.at(-1)).toMatchObject({ installId, state: 'cancelled', problem: null });
    expect(() => harness.service.cancel(installId)).toThrow(/No install/);
  });
});

describe('remove', () => {
  it('refuses a runtime in use, and removes one that isn’t', async () => {
    let using = true;
    const harness = setup({ inUse: () => Promise.resolve(using) });
    const dir = await installed(harness.dataDir, 'php', '8.4.23');
    await expect(harness.service.remove('php', '8.4.23')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'runtimeInUse' },
    });
    using = false;
    await harness.service.remove('php', '8.4.23');
    expect((await harness.service.list()).find((r) => r.version === '8.4.23')?.state).toBe('available');
    expect(harness.changes()).toBe(1);
    await expect(harness.service.remove('php', '8.4.23')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(dir).toContain(harness.dataDir);
  });

  // The follow-up to #340: a code run claims its binary in shared runtimes, and that counts as in use too.
  it('refuses one whose binary a code run has claimed, until the run lets go', async () => {
    const harness = setup();
    const dir = await installed(harness.dataDir, 'php', '8.4.23');
    const release = claimRuntime(path.join(dir, 'php'));
    try {
      expect((await harness.service.list()).find((r) => r.version === '8.4.23')?.inUse).toBe(true);
      await expect(harness.service.remove('php', '8.4.23')).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'runtimeInUse' },
      });
    } finally {
      release();
    }
    await harness.service.remove('php', '8.4.23');
    expect((await harness.service.list()).find((r) => r.version === '8.4.23')?.state).toBe('available');
  });
});

describe('the rung’s pick', () => {
  it('is the newest build here whose version the constraint takes', async () => {
    const { service } = setup();
    expect(await service.installable('php', (v) => phpSatisfies(v, '^8.4'))).toBe('8.5.8');
    expect(await service.installable('php', (v) => phpSatisfies(v, '~8.4.0'))).toBe('8.4.23');
    expect(await service.installable('php', (v) => phpSatisfies(v, '^9.0'))).toBeNull();
    expect(await service.installable('node', () => true)).toBeNull();
  });

  // Review of #331: an installed build that serves the site already is the answer; offering another repeats forever.
  it('is none while an installed managed build already satisfies the constraint', async () => {
    const { dataDir, service } = setup();
    await installed(dataDir, 'php', '8.4.22');
    expect(await service.installable('php', (v) => phpSatisfies(v, '~8.4.0'))).toBeNull();
    expect(await service.installable('php', (v) => phpSatisfies(v, '^8.5'))).toBe('8.5.8');
  });
});

// Review of #331: sites.fixCheck's installPhp and installNode install only what the site's own rung offers, and the
// version that rung names; a site whose rung offers nothing is refused before anything downloads.
describe('the rung’s install', () => {
  const site = (patch: Partial<Site> = {}): Site =>
    ({
      id: 's1',
      name: 'shop',
      kind: 'laravel',
      php: { setting: '', runtime: null, problem: 'phpNotFound' },
      node: null,
      ...patch,
    }) as Site;
  const facts = (patch: Partial<SiteFacts> = {}): SiteFacts =>
    ({ phpConstraint: '^8.4', nodeConstraint: null, ...patch }) as SiteFacts;
  const fakeManaged = (pick: string | null) => {
    const installs: string[] = [];
    return {
      installs,
      installable: () => Promise.resolve(pick),
      install: (kind: ManagedRuntimeKind, version: string) => {
        installs.push(`${kind}@${version}`);
        return Promise.resolve({ installId: 'install-1' });
      },
    };
  };

  it('installs the rung’s pick and answers its installId', async () => {
    const managed = fakeManaged('8.5.8');
    expect(await installFromRung('installPhp', site(), facts(), managed)).toEqual({
      process: null,
      installId: 'install-1',
    });
    expect(managed.installs).toEqual(['php@8.5.8']);
  });

  it('refuses an action the rung doesn’t offer: no Node here, a PHP the user picked, or a PHP that serves', async () => {
    const managed = fakeManaged('24.22.1');
    await expect(installFromRung('installNode', site(), facts(), managed)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    const picked = site({ php: { setting: '/opt/php', runtime: null, problem: 'phpNotFound' } });
    await expect(installFromRung('installPhp', picked, facts(), managed)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    const served = site({
      php: {
        setting: '',
        runtime: { binary: '/usr/bin/php', version: '8.4.3', source: 'path', wrapper: null, usable: true },
        problem: null,
      },
    });
    await expect(installFromRung('installPhp', served, facts(), managed)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(managed.installs).toEqual([]);
  });

  it('says no build serves the site when the manifest has none', async () => {
    await expect(installFromRung('installPhp', site(), facts(), fakeManaged(null))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notAvailableHere' },
    });
  });
});

describe('the shipped manifest', () => {
  const builds = (kind: string, versions: string[], targets: string[]) =>
    versions.flatMap((line) => targets.map((target) => `${kind} ${line} ${target}`));

  it('has PHP 8.2 to 8.5 and Node 22 and 24 for every OS and CPU of the plan', () => {
    const have = new Set(MANIFEST.map((e) => `${e.kind} ${e.line} ${e.os}-${e.arch}`));
    const want = [
      ...builds(
        'php',
        ['8.2', '8.3', '8.4', '8.5'],
        ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-arm64', 'linux-x64'],
      ),
      ...builds(
        'node',
        ['22', '24'],
        ['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64', 'linux-arm64', 'linux-x64'],
      ),
    ];
    expect(want.filter((build) => !have.has(build))).toEqual([]);
  });

  it('is https only, and each entry names its own URL’s host', () => {
    for (const e of MANIFEST) {
      const url = new URL(e.url);
      expect(url.protocol, e.url).toBe('https:');
      expect(e.hosts, e.url).toContain(url.hostname);
    }
  });

  it('checks Windows Node and cloudflared against their publishers, and nothing else claims a signer', () => {
    // The installer checks whatever signer an entry names, so this pins who signs what.
    const signers: Record<string, string> = { node: 'OpenJS Foundation', cloudflared: 'Cloudflare, Inc.' };
    for (const e of MANIFEST)
      expect(e.signer, `${e.kind} ${e.version} ${e.os}`).toBe(e.os === 'win32' ? signers[e.kind] : undefined);
  });
});

import { describe, expect, it } from 'vitest';

import { entryFor, loadManifest, MANIFEST } from '#core/runtimes/managed/manifest';

// The pinned manifest (sites Phase 3 plan §3.1.1): the only place a download URL, its hosts, its size and its SHA-256
// come from. It ships inside the signed app, so it is the trust root; these rules hold before anything uses it.

const entry = (patch: Record<string, unknown> = {}) => ({
  kind: 'php',
  version: '8.4.23',
  line: '8.4',
  os: 'darwin',
  arch: 'arm64',
  url: 'https://dl.static-php.dev/static-php-cli/common/php-8.4.23-cli-macos-aarch64.tar.gz',
  hosts: ['dl.static-php.dev'],
  size: 21_000_000,
  sha256: 'a'.repeat(64),
  archive: 'tar.gz',
  strip: 0,
  bin: 'php',
  unpackedMax: 100_000_000,
  licence: 'PHP-3.01',
  upstream: { checksums: null, signature: null },
  ...patch,
});

const refuses = (patch: Record<string, unknown>, options?: { allowLoopback?: boolean }) =>
  expect(() => loadManifest([entry(patch)], options), JSON.stringify(patch)).toThrow();

describe('the manifest', () => {
  it('parses a pinned entry', () => {
    expect(loadManifest([entry()])).toEqual([entry()]);
  });

  it('downloads over https only, from a host the entry names', () => {
    refuses({ url: 'http://dl.static-php.dev/php.tar.gz' });
    refuses({ url: 'https://evil.example/php.tar.gz' });
    refuses({ url: 'https://user:pw@dl.static-php.dev/php.tar.gz' });
    refuses({ hosts: ['dl.static-php.dev', 'Bad Host'] });
    refuses({ hosts: [] });
  });

  it('takes a loopback http URL only when a test asks for it', () => {
    const local = { url: 'http://127.0.0.1:8123/php.tar.gz', hosts: ['127.0.0.1'] };
    refuses(local);
    expect(loadManifest([entry(local)], { allowLoopback: true })).toHaveLength(1);
  });

  it('pins an exact size and a SHA-256, and caps what unpacks', () => {
    refuses({ sha256: 'A'.repeat(64) });
    refuses({ sha256: 'a'.repeat(63) });
    refuses({ size: 0 });
    refuses({ unpackedMax: 1000 });
    refuses({ strip: 4 });
    refuses({ archive: 'tar.bz2' });
  });

  it('takes tar.xz for Linux only: macOS and Windows have no xz to unpack it', () => {
    refuses({ archive: 'tar.xz', os: 'darwin' });
    refuses({ archive: 'tar.xz', os: 'win32' });
    expect(() => loadManifest([entry({ archive: 'tar.xz', os: 'linux' })])).not.toThrow();
  });

  it('names its executable inside the runtime folder', () => {
    for (const bin of ['../php', '/usr/bin/php', 'C:\\php\\php.exe', 'bin/../../php', '', 'bin\\php'])
      refuses({ bin });
    expect(loadManifest([entry({ bin: 'bin/php' })])).toHaveLength(1);
  });

  it('holds one entry per kind, version, OS and CPU, and a signer only for Windows', () => {
    expect(() => loadManifest([entry(), entry()])).toThrow();
    refuses({ signer: 'OpenJS Foundation' });
    expect(loadManifest([entry({ os: 'win32', arch: 'x64', signer: 'OpenJS Foundation' })])).toHaveLength(1);
  });

  it('finds the entry for this computer', () => {
    const manifest = loadManifest([entry(), entry({ arch: 'x64', sha256: 'b'.repeat(64) })]);
    expect(entryFor(manifest, 'php', '8.4.23', 'darwin', 'x64')?.sha256).toBe('b'.repeat(64));
    expect(entryFor(manifest, 'php', '8.4.23', 'linux', 'x64')).toBeNull();
    expect(entryFor(manifest, 'node', '8.4.23', 'darwin', 'x64')).toBeNull();
  });

  it('takes a bare executable only as a file of its own, unstripped', () => {
    const binary = { archive: 'binary', os: 'linux', bin: 'cloudflared' };
    expect(loadManifest([entry(binary)])).toHaveLength(1);
    refuses({ ...binary, bin: 'bin/cloudflared' });
    refuses({ ...binary, strip: 1 });
  });

  it('ships a manifest that parses (PR 3 pins its entries)', () => {
    expect(Array.isArray(MANIFEST)).toBe(true);
  });

  // The sites design §8 Phase 3 table, "Where builds exist" (13.17): the native builds per kind and line. A build
  // upstream doesn't make is left to the Compose fallback: MariaDB on macOS and Linux arm64 (its archive has Linux x64
  // tarballs only), Valkey off Linux, and Windows arm64 for everything but Mailpit.
  it.each([
    ['mysql', '8.4', ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64']],
    ['mariadb', '11.8', ['linux-x64', 'win32-x64']],
    ['postgres', '17', ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64']],
    ['postgres', '18', ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64']],
    ['redis', '9', ['linux-arm64', 'linux-x64']],
    ['mailpit', '1', ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']],
    // B8 (WP 13.25): RustFS builds no Intel Mac or Windows arm64 binary.
    ['s3', '1', ['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-x64']],
  ])('pins native %s %s for every build the design names', (kind, line, builds) => {
    const pinned = MANIFEST.filter((each) => each.kind === kind && each.line === line);
    expect([...new Set(pinned.map((each) => `${each.os}-${each.arch}`))].sort()).toEqual(builds);
  });

  it('pins MySQL 8.4 for macOS x64 from 8.4.11, the last patch upstream built for Intel', () => {
    const intel = MANIFEST.filter(
      (each) => each.kind === 'mysql' && each.os === 'darwin' && each.arch === 'x64',
    );
    expect(intel.map((each) => each.version)).toEqual(['8.4.11']);
    expect(intel[0]).toMatchObject({
      url: 'https://cdn.mysql.com/Downloads/MySQL-8.4/mysql-8.4.11-macos15-x86_64.tar.gz',
      hosts: ['cdn.mysql.com'],
      archive: 'tar.gz',
      bin: 'bin/mysqld',
    });
  });

  // B8 (WP 13.25): the S3 service's RustFS 1.0.5, from its GitHub release, each zip holding the bare binary; Linux's are
  // the static musl builds, so no glibc version stands in the way. The checksums file cross-checked every SHA-256.
  it('pins RustFS 1.0.5 from its GitHub release, the static builds on Linux', () => {
    const builds = MANIFEST.filter((each) => each.kind === 's3');
    for (const build of builds) {
      expect(build.url).toMatch(
        /^https:\/\/github\.com\/rustfs\/rustfs\/releases\/download\/1\.0\.5\/rustfs-/,
      );
      expect(build).toMatchObject({
        version: '1.0.5',
        archive: 'zip',
        strip: 0,
        bin: build.os === 'win32' ? 'rustfs.exe' : 'rustfs',
        licence: 'Apache-2.0',
        hosts: ['github.com', 'release-assets.githubusercontent.com'],
        upstream: { checksums: 'https://github.com/rustfs/rustfs/releases/download/1.0.5/SHA256SUMS' },
      });
      if (build.os === 'linux') expect(build.url).toContain('-musl-');
    }
  });

  // Round 6 (sites 13.18, Q13): Share's cloudflared, from Cloudflare's GitHub releases, for every OS {brand} ships on.
  it('pins cloudflared for macOS, Linux and Windows x64, signed by Cloudflare on Windows', () => {
    const builds = MANIFEST.filter((each) => each.kind === 'cloudflared');
    expect(builds.map((each) => `${each.os}-${each.arch}`).sort()).toEqual([
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-x64',
      'win32-x64',
    ]);
    for (const build of builds) {
      expect(build.url).toMatch(/^https:\/\/github\.com\/cloudflare\/cloudflared\/releases\/download\//);
      expect(build.hosts).toEqual(['github.com', 'release-assets.githubusercontent.com']);
      expect(build.licence).toBe('Apache-2.0');
      expect(build.archive).toBe(build.os === 'darwin' ? 'tar.gz' : 'binary');
      expect(build.bin).toBe(build.os === 'win32' ? 'cloudflared.exe' : 'cloudflared');
    }
    expect(entryFor(MANIFEST, 'cloudflared', builds[0]!.version, 'win32', 'x64')?.signer).toBe(
      'Cloudflare, Inc.',
    );
  });
});

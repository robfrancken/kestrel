import { describe, expect, it } from 'vitest';

import {
  entryProblem,
  hashesTheBinary,
  isWanted,
  mergeEntries,
  parseShasums,
  parseSpec,
  targetsFor,
  upstreamHash,
} from '../runtimes-pin.mjs';

// sites Phase 3 plan §3.1.1 (WP 13.15b): the pin script's own rules. Each build's URL is upstream's, https; Node's
// hashes come from its SHASUMS256.txt; an entry whose URL's host isn't among its hosts never reaches the manifest; and
// pinning again replaces an entry in place.

const HASH = 'a'.repeat(64);

describe('targetsFor', () => {
  it('names static-php-cli’s common builds, and its Windows spc-max zip', () => {
    const targets = targetsFor('php', '8.4.23');
    expect(targets.map((t) => `${t.os}-${t.arch}`)).toEqual([
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-x64',
      'win32-x64',
    ]);
    expect(targets[0]).toMatchObject({
      url: 'https://dl.static-php.dev/static-php-cli/common/php-8.4.23-cli-macos-aarch64.tar.gz',
      line: '8.4',
      bin: 'php',
      strip: 0,
      upstream: { checksums: null, signature: null },
    });
    expect(targets[4]).toMatchObject({
      url: 'https://dl.static-php.dev/static-php-cli/windows/spc-max/php-8.4.23-cli-win.zip',
      archive: 'zip',
      bin: 'php.exe',
    });
  });

  it('names Node’s release files, with SHASUMS256.txt and the Windows signer', () => {
    const targets = targetsFor('node', '24.22.1');
    expect(targets).toHaveLength(6);
    expect(targets[0]).toMatchObject({
      url: 'https://nodejs.org/dist/v24.22.1/node-v24.22.1-darwin-arm64.tar.gz',
      line: '24',
      bin: 'bin/node',
      strip: 1,
      upstream: { checksums: 'https://nodejs.org/dist/v24.22.1/SHASUMS256.txt', signature: 'gpg' },
    });
    const windows = targets.filter((t) => t.os === 'win32');
    expect(windows.map((t) => [t.arch, t.archive, t.bin, t.signer])).toEqual([
      ['x64', 'zip', 'node.exe', 'OpenJS Foundation'],
      ['arm64', 'zip', 'node.exe', 'OpenJS Foundation'],
    ]);
    expect(targets.filter((t) => t.os !== 'win32').every((t) => t.signer === undefined)).toBe(true);
  });

  // Sites Phase 3 PR 10: theseus-rs builds, each with its own .sha256, versioned as postgres --version prints them.
  it('names theseus-rs’s Postgres builds by their tag, each checked against its own .sha256', () => {
    const targets = targetsFor('postgres', '18.6.1');
    expect(targets.map((t) => `${t.os}-${t.arch}`)).toEqual([
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-x64',
      'win32-x64',
    ]);
    const url =
      'https://github.com/theseus-rs/postgresql-binaries/releases/download/18.6.1/postgresql-18.6.1-aarch64-apple-darwin.tar.gz';
    expect(targets[0]).toMatchObject({
      version: '18.6',
      line: '18',
      url,
      strip: 1,
      bin: 'bin/postgres',
      licence: 'PostgreSQL',
      upstream: { checksums: `${url}.sha256`, signature: null },
    });
    expect(targets[4]).toMatchObject({ archive: 'zip', bin: 'bin/postgres.exe' });
    expect(targets[3]?.url).toContain('x86_64-unknown-linux-gnu.tar.gz');
  });

  it('names Mailpit’s release files, which upstream publishes no checksums for', () => {
    const targets = targetsFor('mailpit', '1.32.0');
    expect(targets.map((t) => `${t.os}-${t.arch}`)).toEqual([
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-x64',
      'win32-x64',
      'win32-arm64',
    ]);
    expect(targets[1]).toMatchObject({
      version: '1.32.0',
      line: '1',
      url: 'https://github.com/axllent/mailpit/releases/download/v1.32.0/mailpit-darwin-amd64.tar.gz',
      strip: 0,
      bin: 'mailpit',
      licence: 'MIT',
      upstream: { checksums: null, signature: null },
    });
    expect(targets[5]).toMatchObject({ archive: 'zip', bin: 'mailpit.exe' });
  });

  it('names MySQL’s builds on its CDN: macOS 15, the Linux glibc 2.28 tar.xz builds, the Windows zip', () => {
    const targets = targetsFor('mysql', '8.4.13');
    expect(targets.map((t) => `${t.os}-${t.arch}:${t.archive}`)).toEqual([
      'darwin-arm64:tar.gz',
      'darwin-x64:tar.gz',
      'linux-arm64:tar.xz',
      'linux-x64:tar.xz',
      'win32-x64:zip',
    ]);
    expect(targets[0]).toMatchObject({
      version: '8.4.13',
      line: '8.4',
      url: 'https://cdn.mysql.com/Downloads/MySQL-8.4/mysql-8.4.13-macos15-arm64.tar.gz',
      strip: 1,
      bin: 'bin/mysqld',
      licence: 'GPL-2.0-only',
      // Upstream signs each file (.asc) but lists no SHA-256: the script hashes the download.
      upstream: { checksums: null, signature: 'gpg' },
    });
    expect(targets[1]?.url).toBe(
      'https://cdn.mysql.com/Downloads/MySQL-8.4/mysql-8.4.13-macos15-x86_64.tar.gz',
    );
    // arm64 has no minimal build: only the full one.
    expect(targets[2]?.url).toBe(
      'https://cdn.mysql.com/Downloads/MySQL-8.4/mysql-8.4.13-linux-glibc2.28-aarch64.tar.xz',
    );
    expect(targets[3]?.url).toBe(
      'https://cdn.mysql.com/Downloads/MySQL-8.4/mysql-8.4.13-linux-glibc2.28-x86_64-minimal.tar.xz',
    );
    expect(targets[4]).toMatchObject({ bin: 'bin/mysqld.exe' });
  });

  it('names MariaDB’s Linux and Windows builds, each checked against its folder’s sha256sums.txt', () => {
    const targets = targetsFor('mariadb', '11.8.9');
    expect(targets.map((t) => `${t.os}-${t.arch}`)).toEqual(['linux-x64', 'win32-x64']);
    expect(targets[0]).toMatchObject({
      line: '11.8',
      url: 'https://archive.mariadb.org/mariadb-11.8.9/bintar-linux-systemd-x86_64/mariadb-11.8.9-linux-systemd-x86_64.tar.gz',
      archive: 'tar.gz',
      strip: 1,
      bin: 'bin/mariadbd',
      licence: 'GPL-2.0-only',
      upstream: {
        checksums: 'https://archive.mariadb.org/mariadb-11.8.9/bintar-linux-systemd-x86_64/sha256sums.txt',
        signature: null,
      },
    });
    expect(targets[1]).toMatchObject({
      url: 'https://archive.mariadb.org/mariadb-11.8.9/winx64-packages/mariadb-11.8.9-winx64.zip',
      archive: 'zip',
      bin: 'bin/mariadbd.exe',
    });
  });

  it('names Valkey’s Ubuntu 22.04 builds for Redis, each with its .sha256', () => {
    const targets = targetsFor('redis', '9.0.6');
    expect(targets.map((t) => `${t.os}-${t.arch}`)).toEqual(['linux-arm64', 'linux-x64']);
    expect(targets[1]).toMatchObject({
      version: '9.0.6',
      line: '9',
      url: 'https://download.valkey.io/releases/valkey-9.0.6-jammy-x86_64.tar.gz',
      strip: 1,
      bin: 'bin/valkey-server',
      licence: 'BSD-3-Clause',
      upstream: {
        checksums: 'https://download.valkey.io/releases/valkey-9.0.6-jammy-x86_64.tar.gz.sha256',
        signature: null,
      },
    });
  });

  it('names cloudflared’s release files: macOS .tgz, the bare Linux and Windows executables', () => {
    const targets = targetsFor('cloudflared', '2026.10.7');
    expect(targets.map((t) => `${t.os}-${t.arch}`)).toEqual([
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-x64',
      'win32-x64',
    ]);
    const notes = 'https://api.github.com/repos/cloudflare/cloudflared/releases/tags/2026.10.7';
    expect(targets[1]).toMatchObject({
      version: '2026.10.7',
      line: '2026',
      url: 'https://github.com/cloudflare/cloudflared/releases/download/2026.10.7/cloudflared-darwin-amd64.tgz',
      archive: 'tar.gz',
      strip: 0,
      bin: 'cloudflared',
      licence: 'Apache-2.0',
      upstream: { checksums: notes, signature: null },
    });
    expect(targets[3]).toMatchObject({
      url: 'https://github.com/cloudflare/cloudflared/releases/download/2026.10.7/cloudflared-linux-amd64',
      archive: 'binary',
      bin: 'cloudflared',
    });
    expect(targets[4]).toMatchObject({
      url: 'https://github.com/cloudflare/cloudflared/releases/download/2026.10.7/cloudflared-windows-amd64.exe',
      archive: 'binary',
      bin: 'cloudflared.exe',
      upstream: { checksums: notes, signature: 'authenticode' },
      signer: 'Cloudflare, Inc.',
    });
  });

  // Cloudflare's release notes list each macOS .tgz by the hash of the cloudflared inside it, not of the .tgz.
  it('checks cloudflared’s macOS builds by the executable inside, and every other build by its download', () => {
    const [darwin, , linux] = targetsFor('cloudflared', '2026.10.7');
    expect(hashesTheBinary(darwin)).toBe(true);
    expect(hashesTheBinary(linux)).toBe(false);
    expect(targetsFor('node', '24.22.1').some(hashesTheBinary)).toBe(false);
  });

  it('refuses anything but a full version, and kinds it doesn’t know', () => {
    expect(() => targetsFor('php', '8.4')).toThrow(/Not a version/);
    expect(() => targetsFor('php', '8.4.23/../x')).toThrow(/Not a version/);
    expect(() => targetsFor('caddy', '2.10.2')).toThrow(/doesn’t know caddy/);
  });
});

describe('parseSpec', () => {
  it('reads a kind, a version and the builds to pin, by OS or by OS and CPU', () => {
    expect(parseSpec('php@8.4.20:win32')).toEqual({ kind: 'php', version: '8.4.20', builds: ['win32'] });
    expect(parseSpec('php@8.4.23:darwin,linux')).toEqual({
      kind: 'php',
      version: '8.4.23',
      builds: ['darwin', 'linux'],
    });
    expect(parseSpec('mysql@8.4.11:darwin-x64')).toEqual({
      kind: 'mysql',
      version: '8.4.11',
      builds: ['darwin-x64'],
    });
    expect(parseSpec('node@24.22.1')).toEqual({ kind: 'node', version: '24.22.1', builds: null });
  });

  it('refuses an OS or CPU it doesn’t know, or anything else after the version', () => {
    expect(() => parseSpec('php@8.4.20:windows')).toThrow(/Not a pin spec/);
    expect(() => parseSpec('php@8.4.20:darwin-ia32')).toThrow(/Not a pin spec/);
    expect(() => parseSpec('php@8.4.20;rm')).toThrow(/Not a pin spec/);
  });
});

describe('isWanted', () => {
  const target = { os: 'darwin', arch: 'x64' };

  it('takes every build without a list, or one whose OS or OS and CPU the list names', () => {
    expect(isWanted(target, null)).toBe(true);
    expect(isWanted(target, ['darwin'])).toBe(true);
    expect(isWanted(target, ['linux', 'darwin-x64'])).toBe(true);
    expect(isWanted(target, ['darwin-arm64'])).toBe(false);
    expect(isWanted(target, ['win32'])).toBe(false);
  });
});

describe('parseShasums', () => {
  it('reads each line’s hash by file name, in lowercase', () => {
    const sums = parseShasums(
      `${'A'.repeat(64)}  node-v24.22.1-darwin-arm64.tar.gz\r\n${'b'.repeat(64)} *node-v24.22.1-win-x64.zip\nnot a line\n`,
    );
    expect(sums.get('node-v24.22.1-darwin-arm64.tar.gz')).toBe('a'.repeat(64));
    expect(sums.get('node-v24.22.1-win-x64.zip')).toBe('b'.repeat(64));
    expect(sums.size).toBe(2);
  });

  it('reads a name written from the current folder (MariaDB’s Windows list) as the file’s own', () => {
    expect(
      parseShasums(`${'c'.repeat(64)}  ./mariadb-11.8.9-winx64.zip\n`).get('mariadb-11.8.9-winx64.zip'),
    ).toBe('c'.repeat(64));
  });
});

describe('parseShasums on release notes', () => {
  it('reads cloudflared’s `file: hash` lines from a GitHub release’s notes', () => {
    const notes = JSON.stringify({
      body: `### SHA256 Checksums:\n\`\`\`\ncloudflared-linux-amd64: ${'D'.repeat(64)}\ncloudflared-windows-amd64.exe: ${'e'.repeat(64)}\n\`\`\`\n`,
    });
    const sums = parseShasums(
      notes,
      'https://api.github.com/repos/cloudflare/cloudflared/releases/tags/2026.10.7',
    );
    expect(sums.get('cloudflared-linux-amd64')).toBe('d'.repeat(64));
    expect(sums.get('cloudflared-windows-amd64.exe')).toBe('e'.repeat(64));
    expect(sums.size).toBe(2);
  });
});

// Review of #331: a checksums file that doesn't list the build is an error, never a quiet fall back to hashing a download.
describe('upstreamHash', () => {
  const url = 'https://nodejs.org/dist/v24.22.1/node-v24.22.1-darwin-arm64.tar.gz';

  it('is the listed hash, or null where upstream publishes no checksums', () => {
    expect(upstreamHash(new Map([['node-v24.22.1-darwin-arm64.tar.gz', HASH]]), url)).toBe(HASH);
    expect(upstreamHash(null, url)).toBeNull();
  });

  it('throws when the checksums file doesn’t list the build', () => {
    expect(() => upstreamHash(new Map([['other.tar.gz', HASH]]), url)).toThrow(/isn’t listed/);
  });
});

describe('entryProblem', () => {
  const entry = {
    ...targetsFor('node', '24.22.1')[0],
    hosts: ['nodejs.org'],
    size: 1,
    sha256: HASH,
    unpackedMax: 2,
  };

  it('passes an https entry whose host is among its hosts', () => {
    expect(entryProblem(entry)).toBeNull();
  });

  it('refuses http, a host not listed, and a missing hash or size', () => {
    expect(entryProblem({ ...entry, url: entry.url.replace('https:', 'http:') })).toMatch(/isn’t https/);
    expect(entryProblem({ ...entry, hosts: ['cdn.example.com'] })).toMatch(/isn’t among/);
    expect(entryProblem({ ...entry, sha256: 'x' })).toMatch(/no SHA-256/);
    expect(entryProblem({ ...entry, size: 0 })).toMatch(/no size/);
  });

  it('keeps tar.xz to Linux', () => {
    expect(entryProblem({ ...entry, archive: 'tar.xz', os: 'linux' })).toBeNull();
    expect(entryProblem({ ...entry, archive: 'tar.xz', os: 'win32' })).toMatch(/Linux only/);
    expect(entryProblem({ ...entry, archive: 'tar.xz', os: 'darwin' })).toMatch(/Linux only/);
  });
});

describe('mergeEntries', () => {
  const at = (kind, version, os, arch, sha256 = HASH) => ({ kind, version, os, arch, sha256 });

  it('replaces an entry for the same build, and sorts by kind, version, OS and CPU', () => {
    const merged = mergeEntries(
      [at('php', '8.10.1', 'linux', 'x64'), at('node', '24.22.1', 'win32', 'x64', 'b'.repeat(64))],
      [at('php', '8.4.23', 'darwin', 'arm64'), at('node', '24.22.1', 'win32', 'x64')],
    );
    expect(merged.map((e) => `${e.kind}@${e.version}/${e.os}-${e.arch}`)).toEqual([
      'node@24.22.1/win32-x64',
      'php@8.4.23/darwin-arm64',
      'php@8.10.1/linux-x64',
    ]);
    expect(merged[0].sha256).toBe(HASH);
  });
});

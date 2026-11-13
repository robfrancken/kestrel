#!/usr/bin/env node
// Pins managed-runtime downloads for packages/core/src/runtimes/managed/manifest.json (sites Phase 3 plan §3.1.1): a
// maintainer's tool, never shipped. For each build of a version it records the exact size, the SHA-256 and every host
// the URL redirects through, https only. It prefers the checksums upstream publishes (Node's SHASUMS256.txt): the size
// then comes from a HEAD request, and nothing is downloaded. Only where upstream publishes none (static-php-cli) does
// it download a build to hash it, one at a time, into a temporary folder it removes. It never runs what it downloads.
// cloudflared's checksums are in its GitHub release's notes, and for each macOS .tgz they hash the executable inside:
// those builds are downloaded and unpacked, and the executable's hash is checked against the notes.
// `--codesign` (macOS) also prints `codesign -dv` for each darwin-arm64 binary, from a copy unpacked into that folder:
// codesign reads the signature, it doesn't run the binary.
//
// Usage: node scripts/runtimes-pin.mjs [--write] [--codesign] <kind>@<version>[:<os>[-<arch>],…]…
//   e.g. php@8.4.23:darwin,linux php@8.4.20:win32 node@24.22.1 mysql@8.4.11:darwin-x64
// A version pins every build upstream has for it, or only those for the OSes (or OS and CPU) named: static-php-cli's
// Windows builds trail by a few patches, and MySQL's last macOS x64 build is 8.4.11. A target upstream lacks is
// reported and skipped. --write merges the entries into the manifest; without it they are printed.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MANIFEST_FILE = path.join(root, 'packages/core/src/runtimes/managed/manifest.json');

const MIB = 1024 ** 2;
/**
 * Where hashes come from a checksums file, nothing is unpacked here to measure: each kind's cap leaves room for a few
 * releases' growth. Node's archives unpack to under 300 MiB, theseus-rs's Postgres to under 400 MiB, MariaDB 11.8's
 * Linux tarball to 1.4 GB (its Windows zip to 310 MB), Valkey's to 93 MB.
 */
const UNPACKED_MAX = {
  node: 512 * MIB,
  postgres: 1024 * MIB,
  mariadb: 2048 * MIB,
  redis: 256 * MIB,
  cloudflared: 128 * MIB, // one executable of about 55 MB
};
const MAX_REDIRECTS = 5;

const STATIC_PHP = 'https://dl.static-php.dev/static-php-cli';
const PHP_UNIX = /** @type {const} */ ([
  ['darwin', 'arm64', 'macos-aarch64'],
  ['darwin', 'x64', 'macos-x86_64'],
  ['linux', 'arm64', 'linux-aarch64'],
  ['linux', 'x64', 'linux-x86_64'],
]);
// theseus-rs/postgresql-binaries (plan §3.1.2): the Rust target triple per OS and CPU; Windows x64 only.
const POSTGRES_TARGETS = /** @type {const} */ ([
  ['darwin', 'arm64', 'aarch64-apple-darwin', 'tar.gz'],
  ['darwin', 'x64', 'x86_64-apple-darwin', 'tar.gz'],
  ['linux', 'arm64', 'aarch64-unknown-linux-gnu', 'tar.gz'],
  ['linux', 'x64', 'x86_64-unknown-linux-gnu', 'tar.gz'],
  ['win32', 'x64', 'x86_64-pc-windows-msvc', 'zip'],
]);
const MAILPIT_TARGETS = /** @type {const} */ ([
  ['darwin', 'arm64', 'darwin-arm64', 'tar.gz'],
  ['darwin', 'x64', 'darwin-amd64', 'tar.gz'],
  ['linux', 'arm64', 'linux-arm64', 'tar.gz'],
  ['linux', 'x64', 'linux-amd64', 'tar.gz'],
  ['win32', 'x64', 'windows-amd64', 'zip'],
  ['win32', 'arm64', 'windows-arm64', 'zip'],
]);
// MySQL's CDN (plan §3.1.2): macOS 15 (Intel builds stop after 8.4.11), Linux's glibc 2.28 tar.xz (minimal on x64;
// arm64 has only the full 800 MB build), and the Windows zip.
const MYSQL = 'https://cdn.mysql.com/Downloads';
const MYSQL_TARGETS = /** @type {const} */ ([
  ['darwin', 'arm64', 'macos15-arm64', 'tar.gz'],
  ['darwin', 'x64', 'macos15-x86_64', 'tar.gz'],
  ['linux', 'arm64', 'linux-glibc2.28-aarch64', 'tar.xz'],
  ['linux', 'x64', 'linux-glibc2.28-x86_64-minimal', 'tar.xz'],
  ['win32', 'x64', 'winx64', 'zip'],
]);
// MariaDB's archive: Linux x64 and Windows x64; it builds nothing for macOS.
const MARIADB = 'https://archive.mariadb.org';
const MARIADB_TARGETS = /** @type {const} */ ([
  ['linux', 'x64', 'bintar-linux-systemd-x86_64', 'linux-systemd-x86_64', 'tar.gz'],
  ['win32', 'x64', 'winx64-packages', 'winx64', 'zip'],
]);
// Valkey's Ubuntu 22.04 builds, for Redis: Linux only.
const VALKEY = 'https://download.valkey.io/releases';
const VALKEY_TARGETS = /** @type {const} */ ([
  ['linux', 'arm64', 'jammy-arm64'],
  ['linux', 'x64', 'jammy-x86_64'],
]);
// cloudflared's GitHub releases: a .tgz holding the executable for macOS, the bare executable for Linux and Windows.
const CLOUDFLARED_TARGETS = /** @type {const} */ ([
  ['darwin', 'arm64', 'darwin-arm64.tgz', 'tar.gz'],
  ['darwin', 'x64', 'darwin-amd64.tgz', 'tar.gz'],
  ['linux', 'arm64', 'linux-arm64', 'binary'],
  ['linux', 'x64', 'linux-amd64', 'binary'],
  ['win32', 'x64', 'windows-amd64.exe', 'binary'],
]);
const NODE_TARGETS = /** @type {const} */ ([
  ['darwin', 'arm64', 'darwin-arm64', 'tar.gz'],
  ['darwin', 'x64', 'darwin-x64', 'tar.gz'],
  ['linux', 'arm64', 'linux-arm64', 'tar.gz'],
  ['linux', 'x64', 'linux-x64', 'tar.gz'],
  ['win32', 'x64', 'win-x64', 'zip'],
  ['win32', 'arm64', 'win-arm64', 'zip'],
]);

/**
 * @typedef {{ kind: 'php' | 'node' | 'postgres' | 'mailpit' | 'mysql' | 'mariadb' | 'redis' | 'cloudflared',
 *   version: string,
 *   line: string, os: 'darwin' | 'win32' | 'linux',
 *   arch: 'arm64' | 'x64', url: string, archive: 'tar.gz' | 'tar.xz' | 'zip' | 'binary', strip: number, bin: string,
 *   licence: string,
 *   upstream: { checksums: string | null, signature: 'gpg' | 'authenticode' | null }, signer?: string }} Target
 * @typedef {Target & { hosts: string[], size: number, sha256: string, unpackedMax: number }} Entry
 */

/** `php@8.4.20:win32` or `mysql@8.4.11:darwin-x64` as its kind, version and builds (null: every build). */
export function parseSpec(spec) {
  const build = '(?:darwin|linux|win32)(?:-(?:arm64|x64))?';
  const match = new RegExp(`^([a-z]+)@([0-9.]+)(?::(${build}(?:,${build})*))?$`).exec(spec);
  if (!match) throw new Error(`Not a pin spec: ${spec} (kind@version[:os[-arch],…])`);
  return { kind: match[1], version: match[2], builds: match[3] ? match[3].split(',') : null };
}

/** Whether a spec's builds (an OS, or an OS and CPU) take `target`; null takes every one. */
export function isWanted(target, builds) {
  return builds === null || builds.includes(target.os) || builds.includes(`${target.os}-${target.arch}`);
}

/** Every build upstream may have of `kind` at `version` (static-php-cli's `common` builds; Node's release files). */
export function targetsFor(kind, version) {
  if (!/^\d{1,4}(?:\.\d{1,4}){2}$/.test(version)) throw new Error(`Not a version: ${version}`);
  const [major, minor] = version.split('.');
  if (kind === 'php')
    return [
      ...PHP_UNIX.map(([os, arch, name]) => ({
        os,
        arch,
        url: `${STATIC_PHP}/common/php-${version}-cli-${name}.tar.gz`,
      })),
      { os: 'win32', arch: 'x64', url: `${STATIC_PHP}/windows/spc-max/php-${version}-cli-win.zip` },
    ].map(({ os, arch, url }) => ({
      kind,
      version,
      line: `${major}.${minor}`,
      os,
      arch,
      url,
      archive: url.endsWith('.zip') ? 'zip' : 'tar.gz',
      strip: 0,
      bin: os === 'win32' ? 'php.exe' : 'php',
      licence: 'PHP-3.01',
      upstream: { checksums: null, signature: null },
    }));
  if (kind === 'node') {
    const dist = `https://nodejs.org/dist/v${version}`;
    return NODE_TARGETS.map(([os, arch, name, archive]) => ({
      kind,
      version,
      line: major,
      os,
      arch,
      url: `${dist}/node-v${version}-${name}.${archive}`,
      archive,
      strip: 1,
      bin: os === 'win32' ? 'node.exe' : 'bin/node',
      licence: 'MIT',
      upstream: { checksums: `${dist}/SHASUMS256.txt`, signature: 'gpg' },
      ...(os === 'win32' ? { signer: 'OpenJS Foundation' } : {}),
    }));
  }
  if (kind === 'postgres') {
    // A theseus-rs tag is PostgreSQL's major.minor and a build number: 18.6.1 is PostgreSQL 18.6, the version
    // `postgres --version` prints and the installer's probe looks for.
    const [, , build] = version.split('.');
    if (build === undefined) throw new Error(`A theseus-rs tag has three parts: ${version}`);
    const releases = `https://github.com/theseus-rs/postgresql-binaries/releases/download/${version}`;
    return POSTGRES_TARGETS.map(([os, arch, triple, archive]) => {
      const url = `${releases}/postgresql-${version}-${triple}.${archive}`;
      return {
        kind,
        version: `${major}.${minor}`,
        line: major,
        os,
        arch,
        url,
        archive,
        strip: 1,
        bin: os === 'win32' ? 'bin/postgres.exe' : 'bin/postgres',
        licence: 'PostgreSQL',
        upstream: { checksums: `${url}.sha256`, signature: null },
      };
    });
  }
  if (kind === 'mailpit') {
    const releases = `https://github.com/axllent/mailpit/releases/download/v${version}`;
    return MAILPIT_TARGETS.map(([os, arch, name, archive]) => ({
      kind,
      version,
      line: major,
      os,
      arch,
      url: `${releases}/mailpit-${name}.${archive}`,
      archive,
      strip: 0,
      bin: os === 'win32' ? 'mailpit.exe' : 'mailpit',
      licence: 'MIT',
      upstream: { checksums: null, signature: null },
    }));
  }
  if (kind === 'mysql')
    return MYSQL_TARGETS.map(([os, arch, name, archive]) => ({
      kind,
      version,
      line: `${major}.${minor}`,
      os,
      arch,
      url: `${MYSQL}/MySQL-${major}.${minor}/mysql-${version}-${name}.${archive}`,
      archive,
      strip: 1,
      bin: os === 'win32' ? 'bin/mysqld.exe' : 'bin/mysqld',
      licence: 'GPL-2.0-only',
      // Each file has a GPG .asc but no SHA-256 is published: the script hashes the download.
      upstream: { checksums: null, signature: 'gpg' },
    }));
  if (kind === 'mariadb') {
    const release = `${MARIADB}/mariadb-${version}`;
    return MARIADB_TARGETS.map(([os, arch, folder, name, archive]) => ({
      kind,
      version,
      line: `${major}.${minor}`,
      os,
      arch,
      url: `${release}/${folder}/mariadb-${version}-${name}.${archive}`,
      archive,
      strip: 1,
      bin: os === 'win32' ? 'bin/mariadbd.exe' : 'bin/mariadbd',
      licence: 'GPL-2.0-only',
      upstream: { checksums: `${release}/${folder}/sha256sums.txt`, signature: null },
    }));
  }
  if (kind === 'redis')
    return VALKEY_TARGETS.map(([os, arch, name]) => {
      const url = `${VALKEY}/valkey-${version}-${name}.tar.gz`;
      return {
        kind,
        version,
        line: major,
        os,
        arch,
        url,
        archive: 'tar.gz',
        strip: 1,
        bin: 'bin/valkey-server',
        licence: 'BSD-3-Clause',
        upstream: { checksums: `${url}.sha256`, signature: null },
      };
    });
  if (kind === 'cloudflared') {
    const releases = `https://github.com/cloudflare/cloudflared/releases/download/${version}`;
    const notes = `https://api.github.com/repos/cloudflare/cloudflared/releases/tags/${version}`;
    return CLOUDFLARED_TARGETS.map(([os, arch, name, archive]) => ({
      kind,
      version,
      line: major,
      os,
      arch,
      url: `${releases}/cloudflared-${name}`,
      archive,
      strip: 0,
      bin: os === 'win32' ? 'cloudflared.exe' : 'cloudflared',
      licence: 'Apache-2.0',
      upstream: { checksums: notes, signature: os === 'win32' ? 'authenticode' : null },
      ...(os === 'win32' ? { signer: 'Cloudflare, Inc.' } : {}),
    }));
  }
  throw new Error(
    `The pin script doesn’t know ${kind}: php, node, postgres, mailpit, mysql, mariadb, redis and cloudflared only`,
  );
}

/** Whether upstream's listed hash is of the executable inside the archive: cloudflared's macOS .tgz builds. */
export function hashesTheBinary(target) {
  return target.kind === 'cloudflared' && target.archive !== 'binary';
}

/**
 * A SHASUMS256.txt's lines (`<hex>  <file>`) as file → lowercase hash; from a GitHub release (`url` on api.github.com),
 * its notes' `<file>: <hex>` lines (cloudflared's).
 */
export function parseShasums(text, url = null) {
  const github = url !== null && new URL(url).hostname === 'api.github.com';
  const listing = github ? String(JSON.parse(text).body ?? '') : text;
  const sums = new Map();
  for (const line of listing.split(/\r?\n/)) {
    // MariaDB's Windows list names its files from the current folder: `./mariadb-11.8.9-winx64.zip`.
    const match = github
      ? /^(\S+): ([0-9a-fA-F]{64})$/.exec(line.trim())?.slice(1).reverse()
      : /^([0-9a-fA-F]{64}) [ *]?(?:\.\/)?(\S+)$/.exec(line.trim())?.slice(1);
    if (match) sums.set(match[1], match[0].toLowerCase());
  }
  return sums;
}

/**
 * The hash upstream lists for a build's file, or null where upstream publishes no checksums. A checksums file that
 * doesn't list the build is an error, never a quiet fall back to hashing a download (review of #331).
 */
export function upstreamHash(sums, url) {
  if (sums === null) return null;
  const file = path.posix.basename(new URL(url).pathname);
  const hash = sums.get(file);
  if (hash === undefined) throw new Error(`${file} isn’t listed in its checksums file`);
  return hash;
}

/** Why an entry can't go in the manifest, or null: https only, and its URL's host among its hosts. */
export function entryProblem(entry) {
  const url = new URL(entry.url);
  if (url.protocol !== 'https:') return `${entry.url} isn’t https`;
  if (!entry.hosts.includes(url.hostname))
    return `${url.hostname} isn’t among ${entry.kind} ${entry.version}’s hosts`;
  if (entry.archive === 'tar.xz' && entry.os !== 'linux') return `${entry.url}: tar.xz is for Linux only`;
  if (!/^[0-9a-f]{64}$/.test(entry.sha256)) return `${entry.url} has no SHA-256`;
  if (!Number.isInteger(entry.size) || entry.size <= 0) return `${entry.url} has no size`;
  return null;
}

const versionKey = (version) =>
  version
    .split('.')
    .map((part) => part.padStart(4, '0'))
    .join('.');
const entryKey = (entry) => `${entry.kind}@${entry.version}/${entry.os}-${entry.arch}`;

/** The manifest with `pinned` in place of any entry for the same kind, version, OS and CPU, in a stable order. */
export function mergeEntries(existing, pinned) {
  const byKey = new Map(existing.map((entry) => [entryKey(entry), entry]));
  for (const entry of pinned) byKey.set(entryKey(entry), entry);
  return [...byKey.values()].sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) ||
      versionKey(a.version).localeCompare(versionKey(b.version)) ||
      a.os.localeCompare(b.os) ||
      a.arch.localeCompare(b.arch),
  );
}

/**
 * Follows `url`'s redirects by hand, https only, and answers the final response with every host it passed through.
 * A 404 at the end answers null: upstream has no such build.
 */
async function follow(url, method) {
  const hosts = [];
  let next = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (next.protocol !== 'https:') throw new Error(`${next.href}: a redirect off https`);
    if (!hosts.includes(next.hostname)) hosts.push(next.hostname);
    const response = await fetch(next, {
      method,
      redirect: 'manual',
      headers: { 'accept-encoding': 'identity' },
      signal: AbortSignal.timeout(120_000),
    });
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      await response.body?.cancel();
      next = new URL(response.headers.get('location'), next);
      continue;
    }
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return { response, hosts };
  }
  throw new Error(`${url}: more than ${MAX_REDIRECTS} redirects`);
}

/** Downloads `url` into `file`, hashing it as it streams; the byte count must match Content-Length. */
async function download(url, file) {
  const found = await follow(url, 'GET');
  if (found === null) return null;
  const { response, hosts } = found;
  const hash = createHash('sha256');
  let size = 0;
  const count = new Transform({
    transform(chunk, _encoding, done) {
      hash.update(chunk);
      size += chunk.length;
      done(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body),
    count,
    createWriteStream(file, { flags: 'wx', mode: 0o600 }),
  );
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > 0 && length !== size)
    throw new Error(`${url}: ${size} bytes arrived of ${length}`);
  return { hosts, size, sha256: hash.digest('hex') };
}

/** The size HEAD reports, and the hosts on the way; null for a build upstream doesn't have. */
async function head(url) {
  const found = await follow(url, 'HEAD');
  if (found === null) return null;
  const size = Number(found.response.headers.get('content-length'));
  if (!Number.isInteger(size) || size <= 0) throw new Error(`${url}: no Content-Length`);
  return { hosts: found.hosts, size };
}

/** Bytes under `dir`, by lstat: links aren't followed. */
async function treeBytes(dir) {
  let total = 0;
  for (const name of await readdir(dir)) {
    const file = path.join(dir, name);
    const info = await lstat(file).catch(() => null);
    if (info?.isDirectory()) total += await treeBytes(file);
    else if (info?.isFile()) total += info.size;
  }
  return total;
}

/**
 * Unpacks with the system tar (bsdtar reads zip too) into a new folder in `tmp`, or copies a bare executable there
 * under `bin`; never runs anything in it.
 */
async function unpack(archive, tmp, target) {
  const dir = path.join(tmp, 'unpacked');
  await mkdir(dir);
  if (target.archive === 'binary') await copyFile(archive, path.join(dir, target.bin));
  else execFileSync('tar', ['-xf', archive, '-C', dir, '--no-same-owner']);
  return dir;
}

/** A file's SHA-256, streamed. */
async function sha256Of(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/** What `codesign -dv` says of a darwin binary (it prints to stderr): the signature, or why there is none. */
function codesignOf(binary) {
  const result = spawnSync('codesign', ['-dv', '--verbose=2', binary], { encoding: 'utf8' });
  return `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
}

/** Pins one target; null when upstream has no such build. */
async function pin(target, { sums, codesign, log }) {
  const signNeeded = codesign && target.os === 'darwin' && target.arch === 'arm64';
  const listed = upstreamHash(sums, target.url);
  const binHashed = hashesTheBinary(target);
  if (listed !== null && !signNeeded && !binHashed) {
    const found = await head(target.url);
    if (found === null) return null;
    return {
      ...target,
      hosts: found.hosts,
      size: found.size,
      sha256: listed,
      unpackedMax: UNPACKED_MAX[target.kind],
    };
  }
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'runtimes-pin-'));
  try {
    const file = path.join(tmp, `download.${target.archive}`);
    const got = await download(target.url, file);
    if (got === null) return null;
    if (listed !== null && !binHashed && listed !== got.sha256)
      throw new Error(`${target.url}: the download’s SHA-256 isn’t the one upstream lists`);
    const dir = await unpack(file, tmp, target);
    const top = target.strip === 1 ? (await readdir(dir))[0] : '';
    const bin = path.join(dir, top, target.bin);
    if (!(await lstat(bin).catch(() => null))?.isFile())
      throw new Error(`${target.url}: no ${target.bin} inside`);
    if (binHashed && listed !== (await sha256Of(bin)))
      throw new Error(`${target.url}: its ${target.bin}’s SHA-256 isn’t the one upstream lists`);
    if (listed !== null)
      log(
        `  ${target.os}-${target.arch}: ${binHashed ? `its ${target.bin}` : 'the download'} matches upstream’s checksum`,
      );
    if (signNeeded)
      log(
        `  codesign ${target.kind} ${target.version} ${target.os}-${target.arch}:\n    ${codesignOf(bin).split('\n').join('\n    ')}`,
      );
    const unpacked = await treeBytes(dir);
    const unpackedMax =
      listed !== null
        ? Math.max(UNPACKED_MAX[target.kind], Math.ceil((2 * unpacked) / MIB) * MIB)
        : Math.max(got.size, Math.ceil((2 * unpacked) / MIB) * MIB);
    return { ...target, hosts: got.hosts, size: got.size, sha256: got.sha256, unpackedMax };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

const checksumFiles = new Map();

/** A checksums file as file → hash, read once, through follow(): https on every hop, an error status an error. */
async function checksumsOf(url) {
  if (url === null) return null;
  let sums = checksumFiles.get(url);
  if (sums === undefined) {
    const listing = await follow(url, 'GET');
    if (listing === null) throw new Error(`${url}: not found`);
    sums = parseShasums(await listing.response.text(), url);
    checksumFiles.set(url, sums);
  }
  return sums;
}

async function main(argv) {
  const write = argv.includes('--write');
  const codesign = argv.includes('--codesign');
  const specs = argv.filter((arg) => !arg.startsWith('--'));
  if (specs.length === 0) {
    console.error(
      'Usage: node scripts/runtimes-pin.mjs [--write] [--codesign] <kind>@<version>[:<os>[-<arch>],…]…',
    );
    process.exit(2);
  }
  const log = (line) => console.error(line);
  const pinned = [];
  for (const spec of specs) {
    const { kind, version, builds } = parseSpec(spec);
    const targets = targetsFor(kind, version).filter((target) => isWanted(target, builds));
    const checked = targets[0]?.upstream.checksums !== null;
    log(
      `${kind} ${version}${checked ? ' (sizes by HEAD, hashes from upstream’s checksums)' : ' (downloaded to hash)'}`,
    );
    for (const target of targets) {
      // One checksums file per version (Node) or per build (theseus-rs), each read once.
      const sums = await checksumsOf(target.upstream.checksums);
      const entry = await pin(target, { sums, codesign, log });
      if (entry === null) {
        log(`  ${target.os}-${target.arch}: no build upstream, skipped`);
        continue;
      }
      const problem = entryProblem(entry);
      if (problem !== null) throw new Error(problem);
      log(
        `  ${target.os}-${target.arch}: ${entry.size} bytes, ${entry.sha256}, via ${entry.hosts.join(', ')}`,
      );
      pinned.push(entry);
    }
  }
  if (!write) {
    console.log(JSON.stringify(pinned, null, 2));
    return;
  }
  const existing = JSON.parse(await readFile(MANIFEST_FILE, 'utf8'));
  await writeFile(MANIFEST_FILE, `${JSON.stringify(mergeEntries(existing, pinned), null, 2)}\n`);
  log(`Wrote ${pinned.length} entries to ${path.relative(root, MANIFEST_FILE)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv.slice(2));

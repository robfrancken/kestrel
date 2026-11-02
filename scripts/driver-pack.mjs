#!/usr/bin/env node
// `pnpm driver:pack <folder> [--out <file>]` (WP 5.2 PR 3, plan §3.3): an external driver's folder as a .suitedriver,
// the archive the plugin manager installs. It is a zip whose root holds suite-driver.json and the driver's files, laid
// out as `<dataDir>/drivers/<id>/<version>/` holds them (no top folder), with folders 0755 and files keeping their
// execute bit. One archive per platform whose binary is in the folder: it carries that binary only, and the binary must
// match the manifest's SHA-256, which is what the installer checks. Entries are sorted and stamped with one fixed time,
// so packing twice gives the same bytes. A link, a device, a path that leaves the folder, or an archive written inside
// the folder is refused (exit 2). It prints each archive's size and SHA-256, which the registry's listing pins.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

export const USAGE = 'Usage: pnpm driver:pack <driver folder> [--out <file.suitedriver>]';

const MANIFEST = 'suite-driver.json';
/** The installer's limits (ARCHIVE_LIMITS): an archive past them would never install. */
const MAX_ENTRIES = 1000;
const PACKED_MAX = 256 * 1024 * 1024;
const UNPACKED_MAX = 1024 * 1024 * 1024;
const ID = /^[a-z][a-z0-9-]{1,31}$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64', 'win32-arm64'];
/** 1980-01-01 00:00, zip's first day: every entry's time, so the bytes don't depend on when files were written. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

/** A refusal with a message for the user: the script exits 2 with it. */
export class PackError extends Error {}

/**
 * The folder and `--out` for `argv`, or exit code 2 with usage.
 * @param {readonly string[]} argv
 * @returns {{ folder: string, out: string | null } | { exitCode: number, message: string }}
 */
export function packArgs(argv) {
  /** @type {string[]} */
  const positional = [];
  /** @type {string | null} */
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--out' || arg.startsWith('--out=')) {
      const value = arg === '--out' ? argv[++i] : arg.slice('--out='.length);
      if (!value || value.startsWith('--')) return { exitCode: 2, message: `--out needs a file.\n${USAGE}` };
      out = path.resolve(value);
    } else if (arg.startsWith('--')) return { exitCode: 2, message: `Unknown option ${arg}.\n${USAGE}` };
    else positional.push(arg);
  }
  if (positional.length !== 1) return { exitCode: 2, message: USAGE };
  return { folder: path.resolve(positional[0] ?? ''), out };
}

/**
 * The folder's manifest, checked as far as packing needs: its id, version and binaries.
 * @param {string} folder
 * @returns {{ id: string, version: string, binaries: Record<string, { path: string, sha256: string }> }}
 */
export function readManifest(folder) {
  const file = path.join(folder, MANIFEST);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile()) throw new PackError(`${MANIFEST} is missing from ${folder}, or isn't a regular file.`);
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new PackError(`${MANIFEST} isn't valid JSON.`);
  }
  if (typeof manifest?.id !== 'string' || !ID.test(manifest.id))
    throw new PackError(`${MANIFEST} has no valid id.`);
  if (typeof manifest.version !== 'string' || !VERSION.test(manifest.version))
    throw new PackError(`${MANIFEST} has no valid version.`);
  const binaries = manifest.binaries;
  if (typeof binaries !== 'object' || binaries === null)
    throw new PackError(`${MANIFEST} names no binaries.`);
  for (const [platform, binary] of Object.entries(binaries)) {
    const name = binary?.path;
    if (
      !PLATFORMS.includes(platform) ||
      typeof name !== 'string' ||
      !/^[0-9a-f]{64}$/.test(binary.sha256 ?? '') ||
      name.startsWith('/') ||
      /[\\:\0]/.test(name) ||
      name.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
    )
      throw new PackError(`${MANIFEST}'s binary for ${platform} isn't a valid path and SHA-256.`);
  }
  return { id: manifest.id, version: manifest.version, binaries };
}

/** The platforms whose binary is in the folder. */
export function platformsIn(folder) {
  const { binaries } = readManifest(folder);
  return Object.entries(binaries)
    .filter(([, binary]) => lstatSync(path.join(folder, binary.path), { throwIfNoEntry: false })?.isFile())
    .map(([platform]) => platform);
}

/**
 * Every file under `folder` as a path relative to it (with /), refusing links, devices and anything else that isn't a
 * file or a folder.
 */
function walk(folder, relative = '') {
  /** @type {{ name: string, file: string, mode: number }[]} */
  const files = [];
  for (const entry of readdirSync(path.join(folder, relative)).sort()) {
    const name = relative === '' ? entry : `${relative}/${entry}`;
    const file = path.join(folder, name);
    const info = lstatSync(file);
    if (info.isSymbolicLink())
      throw new PackError(`${name} is a link; a driver folder holds only files and folders.`);
    if (info.isDirectory()) files.push(...walk(folder, name));
    else if (info.isFile()) files.push({ name, file, mode: info.mode });
    else throw new PackError(`${name} isn't a file or a folder.`);
  }
  return files;
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * A zip of `entries` (sorted by name; a name ending in / is a folder): deflated files, UTF-8 names, Unix modes, one
 * fixed time.
 * @param {{ name: string, data: Buffer | null, mode: number }[]} entries
 */
function zip(entries) {
  /** @type {Buffer[]} */
  const parts = [];
  /** @type {Buffer[]} */
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const folder = entry.data === null;
    const data = entry.data ?? Buffer.alloc(0);
    const packed = folder ? data : deflateRawSync(data, { level: 9 });
    const method = folder ? 0 : 8;
    const crc = folder ? 0 : crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE((3 << 8) | 20, 4); // made by Unix, so the modes below count
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(method, 10);
    header.writeUInt16LE(DOS_TIME, 12);
    header.writeUInt16LE(DOS_DATE, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(packed.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(name.length, 28);
    // The Unix type and mode in the high 16 bits; MS-DOS's folder flag in the low ones.
    header.writeUInt32LE(
      ((((folder ? 0o040000 : 0o100000) | entry.mode) << 16) | (folder ? 0x10 : 0)) >>> 0,
      38,
    );
    header.writeUInt32LE(offset, 42);
    parts.push(local, name, packed);
    central.push(header, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

/**
 * Packs `folder` for `platform` into `out` (written whole, then renamed into place); answers the archive's size and
 * SHA-256. Throws PackError for what the user must fix.
 * @param {string} folder
 * @param {string} out
 * @param {string} [platform]
 * @returns {Promise<{ sha256: string, size: number }>}
 */
export async function packDriver(folder, out, platform = `${process.platform}-${process.arch}`) {
  const root = path.resolve(folder);
  const target = path.resolve(out);
  const inside = path.relative(root, target);
  if (inside === '' || (!inside.startsWith('..') && !path.isAbsolute(inside)))
    throw new PackError('The archive must be written outside the driver folder.');
  const { binaries } = readManifest(root);
  const binary = binaries[platform];
  const binaryInfo = binary && lstatSync(path.join(root, binary.path), { throwIfNoEntry: false });
  if (!binary || !binaryInfo?.isFile()) throw new PackError(`The folder has no binary for ${platform}.`);
  const bytes = readFileSync(path.join(root, binary.path));
  if (sha256(bytes) !== binary.sha256)
    throw new PackError(`${binary.path} doesn't match the SHA-256 ${MANIFEST} gives for ${platform}.`);
  // Other platforms' binaries go in their own archives.
  const others = new Set(
    Object.entries(binaries)
      .filter(([name]) => name !== platform)
      .map(([, other]) => other.path),
  );
  const files = walk(root).filter((file) => !others.has(file.name) || file.name === binary.path);
  if (files.length > MAX_ENTRIES) throw new PackError(`More than ${MAX_ENTRIES} files.`);
  /** @type {Map<string, { name: string, data: Buffer | null, mode: number }>} */
  const entries = new Map();
  let unpacked = 0;
  for (const file of files) {
    const segments = file.name.split('/');
    for (let end = 1; end < segments.length; end++) {
      const name = `${segments.slice(0, end).join('/')}/`;
      entries.set(name, { name, data: null, mode: 0o755 });
    }
    const data = readFileSync(file.file);
    unpacked += data.length;
    entries.set(file.name, { name: file.name, data, mode: file.mode & 0o111 ? 0o755 : 0o644 });
  }
  if (unpacked > UNPACKED_MAX) throw new PackError('The folder holds more than 1 GiB.');
  if (entries.size > MAX_ENTRIES) throw new PackError(`More than ${MAX_ENTRIES} entries.`);
  const archive = zip([...entries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)));
  if (archive.length > PACKED_MAX) throw new PackError('The archive would be over 256 MiB.');
  const partial = `${target}.partial`;
  try {
    writeFileSync(partial, archive, { mode: 0o644 });
    renameSync(partial, target);
  } finally {
    rmSync(partial, { force: true });
  }
  return { sha256: sha256(archive), size: archive.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = packArgs(process.argv.slice(2));
  if ('message' in args) {
    console.error(args.message);
    process.exitCode = args.exitCode;
  } else {
    try {
      const { id, version } = readManifest(args.folder);
      const platforms = platformsIn(args.folder);
      if (platforms.length === 0) throw new PackError('The folder has no binary its manifest names.');
      if (args.out !== null && platforms.length > 1)
        throw new PackError(
          `The folder has binaries for ${platforms.join(', ')}: leave out --out for one archive each.`,
        );
      for (const platform of platforms) {
        const out = args.out ?? path.resolve(`${id}-${version}-${platform}.suitedriver`);
        const { sha256: hash, size } = await packDriver(args.folder, out, platform);
        console.log(`${out}\n  platform ${platform}, ${size} bytes, SHA-256 ${hash}`);
      }
    } catch (error) {
      if (!(error instanceof PackError)) throw error;
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}

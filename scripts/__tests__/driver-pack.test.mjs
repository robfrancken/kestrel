import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { extractArchive } from '../../packages/core/src/util/install/extract.ts';
import { installFakeDriver } from '../../packages/core/test/external-drivers/fixtures/install-fake.ts';
import { packArgs, packDriver, PackError } from '../driver-pack.mjs';

// `pnpm driver:pack <folder> [--out <file>]` (WP 5.2 PR 3, plan §3.3): a driver folder as a .suitedriver, a zip whose
// root holds suite-driver.json and the files the manifest names, laid out as the drivers folder holds it. One archive
// per platform whose binary is there; the binary must match the manifest's SHA-256. Entries are sorted and stamped
// with one fixed time, so packing twice gives the same bytes.

const PLATFORM = `${process.platform}-${process.arch}`;
const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = (prefix = 'suite-pack-') => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** A driver folder: a manifest naming this platform's binary (and another platform's, absent), plus a README. */
function driverFolder({ binary = Buffer.from('#!/bin/sh\necho driver\n'), pin } = {}) {
  const dir = temp();
  mkdirSync(path.join(dir, 'bin'));
  writeFileSync(path.join(dir, 'bin', 'driver'), binary);
  chmodSync(path.join(dir, 'bin', 'driver'), 0o755);
  writeFileSync(path.join(dir, 'README.md'), '# A driver\n');
  const other = PLATFORM === 'linux-x64' ? 'darwin-arm64' : 'linux-x64';
  const manifest = {
    manifest: 1,
    id: 'csv-files',
    name: 'CSV files',
    version: '0.2.0',
    protocol: '1.0',
    binaries: {
      [PLATFORM]: { path: 'bin/driver', sha256: pin ?? sha256(binary) },
      [other]: { path: 'bin/driver-other', sha256: 'f'.repeat(64) },
    },
    engines: [],
  };
  writeFileSync(path.join(dir, 'suite-driver.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

/** The zip's central directory: each entry's name and Unix mode. */
function entries(zip) {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    const nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30);
    const comment = zip.readUInt16LE(at + 32);
    const mode = zip.readUInt32LE(at + 38) >>> 16;
    out.push({ name: zip.toString('utf8', at + 46, at + 46 + nameLength), mode: mode & 0o777 });
    at += 46 + nameLength + extra + comment;
  }
  return out;
}

describe('packDriver', () => {
  it('packs the manifest, this platform’s binary with its execute bit and the other files, at the root', async () => {
    const dir = driverFolder();
    const out = path.join(temp(), 'csv.suitedriver');
    const { sha256: hash, size } = await packDriver(dir, out, PLATFORM);
    const zip = readFileSync(out);
    expect(size).toBe(zip.length);
    expect(hash).toBe(sha256(zip));
    expect(entries(zip)).toEqual([
      { name: 'README.md', mode: 0o644 },
      { name: 'bin/', mode: 0o755 },
      { name: 'bin/driver', mode: 0o755 },
      { name: 'suite-driver.json', mode: 0o644 },
    ]);
  });

  it('gives the same bytes twice', async () => {
    const dir = driverFolder();
    const [one, two] = [path.join(temp(), 'a.suitedriver'), path.join(temp(), 'b.suitedriver')];
    await packDriver(dir, one, PLATFORM);
    // A later modification time changes nothing: every entry has one fixed time.
    const later = new Date(Date.now() + 3_600_000);
    for (const file of ['README.md', 'bin/driver']) utimesSync(path.join(dir, file), later, later);
    await packDriver(dir, two, PLATFORM);
    expect(readFileSync(one)).toEqual(readFileSync(two));
  });

  it('refuses a link, a binary that doesn’t match its pin, a missing manifest and an archive inside the folder', async () => {
    const linked = driverFolder();
    symlinkSync('/etc/passwd', path.join(linked, 'passwd'));
    await expect(packDriver(linked, path.join(temp(), 'x.suitedriver'), PLATFORM)).rejects.toThrow(
      /passwd.*link/,
    );
    const pinned = driverFolder({ pin: '0'.repeat(64) });
    await expect(packDriver(pinned, path.join(temp(), 'x.suitedriver'), PLATFORM)).rejects.toThrow(/SHA-256/);
    const bare = temp();
    await expect(packDriver(bare, path.join(temp(), 'x.suitedriver'), PLATFORM)).rejects.toThrow(
      /suite-driver\.json/,
    );
    const dir = driverFolder();
    await expect(packDriver(dir, path.join(dir, 'x.suitedriver'), PLATFORM)).rejects.toThrow(
      /outside the driver folder/,
    );
    await expect(packDriver(dir, path.join(temp(), 'x.suitedriver'), 'win32-arm64')).rejects.toThrow(
      /no binary/,
    );
    await expect(packDriver(bare, path.join(temp(), 'y.suitedriver'), PLATFORM)).rejects.toBeInstanceOf(
      PackError,
    );
  });

  it('unpacks with the installer’s extractor into the drivers folder’s layout, the binary matching its pin', async () => {
    const { dir, manifest } = await installFakeDriver(temp('suite-pack-data-'));
    const out = path.join(temp(), 'fake.suitedriver');
    await packDriver(dir, out, PLATFORM);
    const into = path.join(temp(), 'unpacked');
    await extractArchive(out, into, {
      archive: 'zip',
      strip: 0,
      unpackedMax: 1024 ** 3,
      maxEntries: 1000,
      refuseCaseCollisions: true,
    });
    const unpacked = JSON.parse(readFileSync(path.join(into, 'suite-driver.json'), 'utf8'));
    expect(unpacked).toEqual(manifest);
    const binary = manifest.binaries[PLATFORM];
    expect(sha256(readFileSync(path.join(into, binary.path)))).toBe(binary.sha256);
    expect(statSync(path.join(into, binary.path)).mode & 0o100).toBe(0o100);
  });
});

describe('packArgs', () => {
  it('names one archive per platform whose binary is there, by default', () => {
    expect(packArgs(['dist'])).toEqual({ folder: path.resolve('dist'), out: null });
    expect(packArgs(['dist', '--out', 'x.suitedriver'])).toEqual({
      folder: path.resolve('dist'),
      out: path.resolve('x.suitedriver'),
    });
  });

  it('exits 2 with usage on a missing folder, an unknown flag or --out without a value', () => {
    for (const argv of [[], ['dist', '--out'], ['dist', '--zip'], ['a', 'b']])
      expect(packArgs(argv), argv.join(' ')).toMatchObject({ exitCode: 2 });
  });
});

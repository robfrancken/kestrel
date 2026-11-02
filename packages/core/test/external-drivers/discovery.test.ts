import { chmodSync, mkdtempSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { DriverInfo } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { currentPlatform, discoverExternalDrivers } from '#core/external-drivers/discovery';
import { BINARY, install, PLATFORM, recordingLogger, withEngine } from './fixtures';

// WP 5.1 §3.1.1: discovery reads folders and manifests, never a binary, and lists what it can't start as unavailable.

const posix = process.platform !== 'win32';
const uid = process.getuid?.() ?? null;

let roots: string[] = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});
const tempRoot = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-drivers-'));
  roots.push(root);
  return root;
};

const BUILTINS = [
  { engine: 'postgres', urlSchemes: ['postgres', 'postgresql'], fileExtensions: [] },
  { engine: 'sqlite', urlSchemes: ['sqlite'], fileExtensions: ['sqlite', 'db'] },
] as unknown as DriverInfo[];

const discover = (root: string, extra: Partial<Parameters<typeof discoverExternalDrivers>[0]> = {}) => {
  const logger = recordingLogger();
  const found = discoverExternalDrivers({
    driversDir: root,
    platform: PLATFORM,
    builtins: BUILTINS,
    logger,
    uid,
    ...extra,
  });
  return { found, logger };
};

describe('currentPlatform', () => {
  it('names the platforms a manifest can ship, and null for others', () => {
    expect(currentPlatform('darwin', 'arm64')).toBe('darwin-arm64');
    expect(currentPlatform('win32', 'x64')).toBe('win32-x64');
    expect(currentPlatform('freebsd', 'x64')).toBeNull();
    expect(currentPlatform('linux', 'ia32')).toBeNull();
  });
});

describe('discoverExternalDrivers', () => {
  it('answers nothing for a missing drivers folder', () => {
    expect(discover(path.join(tempRoot(), 'none')).found).toEqual([]);
  });

  it('finds a driver and the binary for this platform, with the manifest args', () => {
    const root = tempRoot();
    const dir = install(root);
    const [driver, ...rest] = discover(root).found;
    expect(rest).toEqual([]);
    expect(driver).toMatchObject({ dir, unavailable: null, manifest: { id: 'csv-files', version: '0.1.0' } });
    expect(driver?.launch).toMatchObject({ args: ['--stdio'], cwd: dir });
    expect(driver?.launch?.command.endsWith(path.join('bin', 'driver'))).toBe(true);
  });

  it('picks 0.2.0 over 0.1.0 when both are compatible', () => {
    const root = tempRoot();
    install(root);
    install(root, { manifest: { version: '0.2.0' } });
    const found = discover(root).found;
    expect(found.map((d) => d.manifest.version)).toEqual(['0.2.0']);
  });

  it('picks the compatible 0.1.0 when 0.2.0 speaks 2.0', () => {
    const root = tempRoot();
    install(root);
    install(root, { manifest: { version: '0.2.0', protocol: '2.0' } });
    expect(discover(root).found.map((d) => [d.manifest.version, d.unavailable])).toEqual([['0.1.0', null]]);
  });

  it('lists the highest unavailable: protocol when none is compatible', () => {
    const root = tempRoot();
    install(root, { manifest: { protocol: '2.0' } });
    install(root, { manifest: { version: '0.3.0', protocol: '3.1' } });
    const [driver] = discover(root).found;
    expect(driver?.manifest.version).toBe('0.3.0');
    expect(driver?.unavailable?.reason).toBe('protocol');
    expect(driver?.launch).toBeNull();
  });

  it('lists unavailable: platform when there is no binary for this platform, or the platform is unknown', () => {
    const root = tempRoot();
    install(root);
    expect(discover(root, { platform: 'linux-arm64' }).found[0]?.unavailable?.reason).toBe('platform');
    expect(discover(root, { platform: null }).found[0]?.unavailable?.reason).toBe('platform');
  });

  it('skips folders it cannot trust, and logs each with its reason', () => {
    const root = tempRoot();
    install(root, { idFolder: 'other-name' });
    install(root, { manifest: { id: 'big-one' }, rawManifest: ' '.repeat(1024 * 1024 + 1) });
    install(root, { manifest: { id: 'not-json' }, rawManifest: '{"manifest":' });
    install(root, { manifest: { id: 'pg-driver', ...withEngine('postgres') } });
    install(root, { manifest: { id: 'sqlite-driver', ...withEngine('sqlite2') } });
    install(root, {
      manifest: { id: 'scheme-driver', ...withEngine('scheme', { urlSchemes: ['postgres'] }) },
    });
    install(root, { manifest: { id: 'ext-driver', ...withEngine('ext', { fileExtensions: ['sqlite'] }) } });
    const { found, logger } = discover(root);
    expect(found.map((d) => d.manifest.id)).toEqual(['sqlite-driver']);
    const skipped = logger.lines.filter((line) => line.level === 'warn');
    expect(skipped).toHaveLength(6);
    for (const line of skipped) expect(line.fields).toMatchObject({ reason: expect.any(String) as string });
  });

  it('skips an engine a built-in serves', () => {
    const root = tempRoot();
    install(root, { manifest: { id: 'lite', ...withEngine('sqlite') } });
    const { found, logger } = discover(root, {
      builtins: [...BUILTINS, { engine: 'sqlite', urlSchemes: [], fileExtensions: [] }],
    });
    expect(found).toEqual([]);
    expect(logger.lines.some((line) => line.level === 'warn')).toBe(true);
  });

  it('gives an engine two drivers claim to the driver id that sorts first', () => {
    const root = tempRoot();
    install(root, { manifest: { id: 'zeta-csv' } });
    install(root, { manifest: { id: 'alpha-csv' } });
    const { found, logger } = discover(root);
    expect(found.map((d) => d.manifest.id)).toEqual(['alpha-csv']);
    expect(logger.lines.find((line) => line.fields && 'driverId' in line.fields)?.fields).toMatchObject({
      driverId: 'zeta-csv',
    });
  });

  it.skipIf(!posix)('never reads a binary: one the owner may run but not read is still found', () => {
    const root = tempRoot();
    const dir = install(root, { binaryMode: 0o100 });
    expect(discover(root).found[0]).toMatchObject({ unavailable: null });
    chmodSync(path.join(dir, BINARY), 0o755);
  });

  it('gives a URL scheme or file extension two drivers claim to the id that sorts first, and refuses http, https and file', () => {
    const root = tempRoot();
    install(root, { manifest: { id: 'alpha', ...withEngine('alpha', { urlSchemes: ['shared'] }) } });
    install(root, { manifest: { id: 'beta', ...withEngine('beta', { urlSchemes: ['shared'] }) } });
    install(root, { manifest: { id: 'gamma', ...withEngine('gamma', { fileExtensions: ['dat'] }) } });
    install(root, { manifest: { id: 'delta', ...withEngine('delta', { fileExtensions: ['dat'] }) } });
    for (const scheme of ['http', 'https', 'file'])
      install(root, {
        manifest: { id: `web-${scheme}`, ...withEngine(`web-${scheme}`, { urlSchemes: [scheme] }) },
      });
    const { found, logger } = discover(root);
    expect(found.map((d) => d.manifest.id)).toEqual(['alpha', 'delta']);
    expect(logger.lines.filter((line) => line.level === 'warn')).toHaveLength(5);
  });

  // Review of #493, H1: a manifest whose own engines claim one scheme or extension twice would make the registry throw
  // at start, so discovery skips the whole driver.
  it('skips a driver whose own engines claim one URL scheme or file extension twice', () => {
    const root = tempRoot();
    const twice = (id: string, a: Parameters<typeof withEngine>[1], b: Parameters<typeof withEngine>[1]) => ({
      id,
      engines: [...withEngine(`${id}-a`, a).engines, ...withEngine(`${id}-b`, b).engines],
    });
    install(root, { manifest: twice('scheme-twice', { urlSchemes: ['same'] }, { urlSchemes: ['same'] }) });
    install(root, { manifest: twice('ext-twice', { fileExtensions: ['dat'] }, { fileExtensions: ['dat'] }) });
    install(root, { manifest: twice('fine', { urlSchemes: ['one'] }, { urlSchemes: ['two'] }) });
    const { found, logger } = discover(root);
    expect(found.map((d) => d.manifest.id)).toEqual(['fine']);
    const warnings = logger.lines.filter((line) => line.level === 'warn').map((line) => JSON.stringify(line));
    expect(warnings.some((w) => w.includes('scheme-twice') && w.includes('more than one of its engines'))).toBe(
      true,
    );
    expect(warnings.some((w) => w.includes('ext-twice'))).toBe(true);
  });

  it.skipIf(!posix)('skips a manifest that is a symlink, without following it', () => {
    const root = tempRoot();
    const dir = install(root);
    const elsewhere = path.join(root, 'elsewhere.json');
    renameSync(path.join(dir, 'suite-driver.json'), elsewhere);
    symlinkSync(elsewhere, path.join(dir, 'suite-driver.json'));
    const { found, logger } = discover(root);
    expect(found).toEqual([]);
    expect(logger.lines.some((line) => line.level === 'warn')).toBe(true);
  });

  describe.skipIf(!posix)('ownership and modes (POSIX), every folder from the drivers folder down', () => {
    const warned = (logger: ReturnType<typeof recordingLogger>, named: string): boolean =>
      logger.lines.some((line) => line.level === 'warn' && JSON.stringify(line.fields).includes(named));

    it.each<[string, (root: string, dir: string) => string]>([
      ['the drivers folder writable by everyone', (root) => root],
      ['an id folder writable by others', (_root, dir) => path.dirname(dir)],
      ['a version folder writable by its group', (_root, dir) => dir],
    ])('skips the driver before reading its manifest when %s', (name, folder) => {
      const root = tempRoot();
      const dir = install(root);
      const unsafe = folder(root, dir);
      chmodSync(unsafe, name.includes('group') ? 0o775 : name.includes('others') ? 0o757 : 0o777);
      const { found, logger } = discover(root);
      expect(found).toEqual([]);
      expect(warned(logger, unsafe)).toBe(true);
    });

    it.each<[string, { bin?: number; binary?: number }, string]>([
      ['a bin folder writable by everyone', { bin: 0o777 }, 'csv-files/0.1.0/bin'],
      ['a binary writable by everyone', { binary: 0o777 }, 'csv-files/0.1.0/bin/driver'],
    ])(
      'lists %s unavailable: integrity, naming the path inside the drivers folder',
      (_name, modes, named) => {
        const root = tempRoot();
        const dir = install(root, modes.binary === undefined ? {} : { binaryMode: modes.binary });
        if (modes.bin !== undefined) chmodSync(path.join(dir, 'bin'), modes.bin);
        const { found, logger } = discover(root);
        const [driver] = found;
        expect(driver?.unavailable?.reason).toBe('integrity');
        expect(driver?.launch).toBeNull();
        expect(driver?.unavailable?.message).toContain(named);
        expect(driver?.unavailable?.message).not.toContain(root);
        // The log keeps the full path.
        expect(warned(logger, path.join(root, named))).toBe(true);
      },
    );

    it('skips drivers in a folder another user owns, and checks nothing without a uid', () => {
      const root = tempRoot();
      install(root);
      expect(discover(root, { uid: (uid ?? 0) + 1 }).found).toEqual([]);
      expect(discover(root, { uid: null }).found[0]?.unavailable).toBeNull();
    });
  });
});

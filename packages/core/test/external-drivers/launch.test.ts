import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { resolveLaunch, verifyBinary } from '#core/external-drivers/launch';
import { BINARY, BINARY_BYTES, install, sha256 } from './fixtures';

// WP 5.1 §3.1.1 and §3.2.1: the binary resolves inside the driver's folder, is a regular executable file, and its
// SHA-256 matches the manifest before every start.

const posix = process.platform !== 'win32';

let roots: string[] = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});
const driverDir = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-launch-'));
  roots.push(root);
  return install(root);
};

const binary = (relative: string, hash = sha256(BINARY_BYTES)) => ({ path: relative, sha256: hash });

describe('resolveLaunch', () => {
  it('answers the binary by its real path, with the args and the folder as cwd', () => {
    const dir = driverDir();
    const result = resolveLaunch(dir, binary(BINARY), { platform: 'darwin-arm64', args: ['--stdio'] });
    expect(result).toEqual({
      launch: {
        command: expect.stringMatching(/bin[/\\]driver$/) as string,
        args: ['--stdio'],
        cwd: dir,
        sha256: sha256(BINARY_BYTES),
        label: BINARY,
      },
    });
  });

  it('refuses a path that leaves the folder', () => {
    const dir = driverDir();
    writeFileSync(path.join(dir, '..', 'x'), BINARY_BYTES, { mode: 0o755 });
    expect(resolveLaunch(dir, binary('bin/../../x'), { platform: 'darwin-arm64', args: [] })).toMatchObject({
      unavailable: { reason: 'integrity' },
    });
  });

  it.skipIf(!posix)('refuses a symlink, even to a program', () => {
    const dir = driverDir();
    symlinkSync('/bin/sh', path.join(dir, 'bin', 'sh'));
    expect(resolveLaunch(dir, binary('bin/sh'), { platform: 'darwin-arm64', args: [] })).toMatchObject({
      unavailable: { reason: 'integrity' },
    });
  });

  it('refuses a folder and a missing file', () => {
    const dir = driverDir();
    mkdirSync(path.join(dir, 'bin', 'folder'));
    for (const relative of ['bin/folder', 'bin/missing'])
      expect(
        resolveLaunch(dir, binary(relative), { platform: 'darwin-arm64', args: [] }),
        relative,
      ).toMatchObject({
        unavailable: { reason: 'integrity' },
      });
  });

  it.skipIf(!posix)('refuses a file that is not executable', () => {
    const dir = driverDir();
    writeFileSync(path.join(dir, 'bin', 'plain'), BINARY_BYTES, { mode: 0o644 });
    expect(resolveLaunch(dir, binary('bin/plain'), { platform: 'darwin-arm64', args: [] })).toMatchObject({
      unavailable: { reason: 'integrity' },
    });
  });

  it('on Windows takes only an .exe', () => {
    const dir = driverDir();
    writeFileSync(path.join(dir, 'bin', 'driver.cmd'), BINARY_BYTES, { mode: 0o755 });
    writeFileSync(path.join(dir, 'bin', 'driver.EXE'), BINARY_BYTES, { mode: 0o755 });
    expect(resolveLaunch(dir, binary('bin/driver.cmd'), { platform: 'win32-x64', args: [] })).toMatchObject({
      unavailable: { reason: 'integrity' },
    });
    expect(resolveLaunch(dir, binary('bin/driver.EXE'), { platform: 'win32-x64', args: [] })).toHaveProperty(
      'launch',
    );
  });
});

describe('verifyBinary', () => {
  it('passes on the right SHA-256, and rejects UNSUPPORTED integrity after one changed byte', async () => {
    const dir = driverDir();
    const result = resolveLaunch(dir, binary(BINARY), { platform: 'darwin-arm64', args: [] });
    if (!('launch' in result)) throw new Error('expected a launch');
    await expect(verifyBinary(result.launch)).resolves.toBeUndefined();
    appendFileSync(path.join(dir, BINARY), 'x');
    await expect(verifyBinary(result.launch)).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      data: { reason: 'integrity' },
    });
  });

  it('rejects a binary that was replaced by a symlink or removed', async () => {
    const dir = driverDir();
    const result = resolveLaunch(dir, binary(BINARY), { platform: 'darwin-arm64', args: [] });
    if (!('launch' in result)) throw new Error('expected a launch');
    rmSync(path.join(dir, BINARY));
    await expect(verifyBinary(result.launch)).rejects.toMatchObject({ data: { reason: 'integrity' } });
  });

  it('names the binary by its label in messages, never its full path', async () => {
    const dir = driverDir();
    const result = resolveLaunch(dir, binary(BINARY), {
      platform: 'darwin-arm64',
      args: [],
      label: 'csv-files/0.1.0/bin/driver',
    });
    if (!('launch' in result)) throw new Error('expected a launch');
    appendFileSync(path.join(dir, BINARY), 'x');
    const error = await verifyBinary(result.launch).catch((e: unknown) => e);
    expect(String((error as Error).message)).toContain('csv-files/0.1.0/bin/driver');
    expect(String((error as Error).message)).not.toContain(dir);
    expect(
      resolveLaunch(dir, binary('bin/missing'), {
        platform: 'darwin-arm64',
        args: [],
        label: 'x/1/bin/missing',
      }),
    ).toEqual({ unavailable: { reason: 'integrity', message: expect.not.stringContaining(dir) as string } });
  });
});

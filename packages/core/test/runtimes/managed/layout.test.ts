import { chmodSync, existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  cleanPartial,
  folderBytes,
  installedRuntimes,
  partialRoot,
  removeRuntime,
  runtimeDir,
  writeMarker,
} from '#core/runtimes/managed/layout';
import { tempFolders } from './fixtures';

// Where managed runtimes live (sites Phase 3 plan §3.1.3): <dataDir>/runtimes/<kind>/<version>/, installed once its
// `.installed` marker is written; half-finished work in `.partial/` is gone at the next start.

const folders = tempFolders();
afterEach(() => folders.cleanup());

describe('the runtimes folder', () => {
  it('lists only runtimes whose marker was written, with their executable', async () => {
    const dataDir = folders.make();
    const php = runtimeDir(dataDir, 'php', '8.4.23');
    mkdirSync(php, { recursive: true });
    await writeMarker(php, {
      sha256: 'a'.repeat(64),
      size: 10,
      bin: 'bin/php',
      installedAt: '2026-10-24T10:00:00.000Z',
    });
    mkdirSync(runtimeDir(dataDir, 'node', '24.11.0'), { recursive: true });
    expect(php).toBe(path.join(dataDir, 'runtimes', 'php', '8.4.23'));
    expect(await installedRuntimes(dataDir)).toEqual([
      { kind: 'php', version: '8.4.23', path: php, bin: path.join(php, 'bin/php') },
    ]);
  });

  it('ignores a marker whose executable would leave the folder', async () => {
    const dataDir = folders.make();
    const php = runtimeDir(dataDir, 'php', '8.4.23');
    mkdirSync(php, { recursive: true });
    writeFileSync(
      path.join(php, '.installed'),
      JSON.stringify({ sha256: 'a'.repeat(64), size: 1, bin: '../../x', installedAt: 'x' }),
    );
    expect(await installedRuntimes(dataDir)).toEqual([]);
  });

  it('cleans up partial work and folders without a marker', async () => {
    const dataDir = folders.make();
    mkdirSync(path.join(dataDir, 'runtimes', '.partial', 'install-1'), { recursive: true });
    const half = runtimeDir(dataDir, 'node', '24.11.0');
    mkdirSync(half, { recursive: true });
    await cleanPartial(dataDir);
    expect(existsSync(path.join(dataDir, 'runtimes', '.partial'))).toBe(false);
    expect(existsSync(half)).toBe(false);
  });

  it('removes an installed runtime, and refuses a name that isn’t a kind and version', async () => {
    const dataDir = folders.make();
    const php = runtimeDir(dataDir, 'php', '8.4.23');
    mkdirSync(php, { recursive: true });
    await removeRuntime(dataDir, 'php', '8.4.23');
    expect(existsSync(php)).toBe(false);
    await expect(removeRuntime(dataDir, 'php', '../..')).rejects.toThrow();
    expect(() => runtimeDir(dataDir, 'php', '8.4/../../x')).toThrow();
  });
});

// Review of #331: a version folder counts only when it is a real folder, never a link to one elsewhere; and Remove
// takes the folder out of the listing in one step, so a file it can't delete never leaves half a runtime behind.
describe('links and removal', () => {
  const marker = { sha256: 'a'.repeat(64), size: 10, bin: 'php', installedAt: '2026-10-24T10:00:00.000Z' };

  it('lists no version folder that is a link, and walks none for its disk use', async () => {
    const dataDir = folders.make();
    const elsewhere = path.join(folders.make(), 'planted');
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(path.join(elsewhere, 'php'), Buffer.alloc(4096));
    await writeMarker(elsewhere, marker);
    mkdirSync(path.join(dataDir, 'runtimes', 'php'), { recursive: true });
    symlinkSync(elsewhere, runtimeDir(dataDir, 'php', '8.4.23'));
    expect(await installedRuntimes(dataDir)).toEqual([]);
    expect(await folderBytes(runtimeDir(dataDir, 'php', '8.4.23'))).toBe(0);
    expect(await folderBytes(elsewhere)).toBeGreaterThanOrEqual(4096);
  });

  it('lists no runtime under a kind folder that is a link', async () => {
    const dataDir = folders.make();
    const elsewhere = folders.make();
    const planted = path.join(elsewhere, '8.4.23');
    mkdirSync(planted, { recursive: true });
    await writeMarker(planted, marker);
    mkdirSync(path.join(dataDir, 'runtimes'), { recursive: true });
    symlinkSync(elsewhere, path.join(dataDir, 'runtimes', 'php'));
    expect(await installedRuntimes(dataDir)).toEqual([]);
  });

  it('takes the runtime out of its place first, so a file it can’t delete leaves no half runtime', async () => {
    const dataDir = folders.make();
    const php = runtimeDir(dataDir, 'php', '8.4.23');
    const locked = path.join(php, 'locked');
    mkdirSync(locked, { recursive: true });
    writeFileSync(path.join(locked, 'file'), 'x');
    await writeMarker(php, marker);
    chmodSync(locked, 0o500);
    try {
      await removeRuntime(dataDir, 'php', '8.4.23').catch(() => undefined);
      expect(existsSync(php)).toBe(false);
      expect(await installedRuntimes(dataDir)).toEqual([]);
      // What couldn't go waits in .partial/ for the next start's cleanPartial.
    } finally {
      for (const name of readdirSync(partialRoot(dataDir)))
        chmodSync(path.join(partialRoot(dataDir), name, 'locked'), 0o700);
    }
    await cleanPartial(dataDir);
    expect(existsSync(partialRoot(dataDir))).toBe(false);
  });
});

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  cleanPartial,
  installedRuntimes,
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

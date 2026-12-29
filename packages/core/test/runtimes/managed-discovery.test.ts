import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { PhpRuntime } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  managedBinaries,
  nodeRuntimeCandidates,
  phpRuntimeCandidates,
  type RuntimeSearch,
} from '#core/runtimes/candidates';
import { pickPhp } from '#core/runtimes/constraints';
import { findPhp, phpCandidates, phpRuntimes } from '#core/runtimes/php';
import { realRuntimeFileSystem } from '#core/runtimes/wrappers';
import { fakeFs } from './fake-fs';

// WP 13.15b (sites Phase 3 plan §3.1.3, "Discovery"): runtimes installed from the manifest live under
// <dataDir>/runtimes/<kind>/<version>/ and count once their `.installed` marker names a binary inside the folder.
// Detection finds them after every install of the host's own, so `code` finds a PHP on a machine with none. Hunt 7:
// sites list a managed PHP first, and where versions tie it wins.

const marker = (bin: string): string =>
  JSON.stringify({ sha256: 'a'.repeat(64), size: 1, bin, installedAt: '2026-10-27T10:00:00.000Z' });

const search = (
  platform: NodeJS.Platform,
  files: Record<string, string | null>,
  managedRoot: string | null = '/data',
  pathEnv = '',
): RuntimeSearch => ({
  pathEnv,
  platform,
  home: platform === 'win32' ? 'C:\\Users\\dev' : '/Users/dev',
  env: {},
  fs: fakeFs(platform === 'win32' ? 'win32' : platform === 'darwin' ? 'darwin' : 'linux', files),
  managedRoot,
});

const runtime = (binary: string, version: string, source: PhpRuntime['source']): PhpRuntime => ({
  binary,
  version,
  source,
  wrapper: null,
  usable: true,
});

describe('managed binaries', () => {
  it('lists each installed version newest first, by its marker’s binary', () => {
    const found = managedBinaries(
      search('darwin', {
        '/data/runtimes/php/8.4.23/.installed': marker('php'),
        '/data/runtimes/php/8.4.23/php': null,
        '/data/runtimes/php/8.5.8/.installed': marker('php'),
        '/data/runtimes/php/8.5.8/php': null,
      }),
      'php',
    );
    expect(found).toEqual(['/data/runtimes/php/8.5.8/php', '/data/runtimes/php/8.4.23/php']);
  });

  it('skips a folder with no marker, a bad marker, one naming a path outside, or a missing binary', () => {
    const found = managedBinaries(
      search('linux', {
        '/data/runtimes/php/8.2.32/php': null, // no marker: an install that didn't finish
        '/data/runtimes/php/8.3.32/.installed': '{"not":"a marker"}',
        '/data/runtimes/php/8.3.32/php': null,
        '/data/runtimes/php/8.4.23/.installed': marker('../../../../usr/bin/php'),
        '/data/runtimes/php/8.5.8/.installed': marker('php'), // its php is gone
        '/data/runtimes/php/not-a-version/.installed': marker('php'),
        '/data/runtimes/php/not-a-version/php': null,
      }),
      'php',
    );
    expect(found).toEqual([]);
  });

  it('finds nothing without a data folder', () => {
    const files = {
      '/data/runtimes/php/8.4.23/.installed': marker('php'),
      '/data/runtimes/php/8.4.23/php': null,
    };
    expect(managedBinaries(search('darwin', files, null), 'php')).toEqual([]);
  });
});

describe('discovery', () => {
  it('lists a managed PHP after Homebrew’s, as managed', () => {
    const candidates = phpRuntimeCandidates(
      search('darwin', {
        '/opt/homebrew/bin/php': null,
        '/data/runtimes/php/8.4.23/.installed': marker('php'),
        '/data/runtimes/php/8.4.23/php': null,
      }),
    );
    expect(candidates).toEqual([
      { binary: '/opt/homebrew/bin/php', source: 'homebrew' },
      { binary: '/data/runtimes/php/8.4.23/php', source: 'managed' },
    ]);
  });

  it('lists a managed Node last, on Windows with its own path style', () => {
    const candidates = nodeRuntimeCandidates(
      search(
        'win32',
        {
          'C:\\Program Files\\nodejs\\node.exe': null,
          'C:\\data\\runtimes\\node\\24.22.1\\.installed': marker('node.exe'),
          'C:\\data\\runtimes\\node\\24.22.1\\node.exe': null,
        },
        'C:\\data',
      ),
    );
    expect(candidates).toEqual([
      { binary: 'C:\\Program Files\\nodejs\\node.exe', source: 'programFiles' },
      { binary: 'C:\\data\\runtimes\\node\\24.22.1\\node.exe', source: 'managed' },
    ]);
  });

  it('lists a managed Node’s bin/node on Linux', () => {
    const candidates = nodeRuntimeCandidates(
      search('linux', {
        '/data/runtimes/node/22.23.4/.installed': marker('bin/node'),
        '/data/runtimes/node/22.23.4/bin/node': null,
      }),
    );
    expect(candidates).toEqual([{ binary: '/data/runtimes/node/22.23.4/bin/node', source: 'managed' }]);
  });

  // Hunt 7: a tie goes to the PHP {brand} downloaded and verified, over Homebrew's or MacPorts'.
  it('gives a PHP tie to the managed one, wherever it is listed', () => {
    const homebrew = runtime('/opt/homebrew/bin/php', '8.4.23', 'homebrew');
    const macports = runtime('/opt/local/bin/php84', '8.4.23', 'macports');
    const managed = runtime('/data/runtimes/php/8.4.23/php', '8.4.23', 'managed');
    expect(pickPhp([homebrew, macports, managed], '^8.4').runtime).toBe(managed);
    expect(pickPhp([homebrew, managed], null).runtime).toBe(managed);
    // A newer host PHP is still the newer PHP.
    const newer = runtime('/opt/homebrew/bin/php', '8.4.24', 'homebrew');
    expect(pickPhp([newer, managed], '^8.4').runtime).toBe(newer);
    // None satisfies: the closest offered is the managed one too.
    expect(pickPhp([homebrew, managed], '^8.5').closest).toBe(managed);
  });

  it('lists a managed PHP first, before the host’s', async () => {
    const found = await phpRuntimes(
      search('darwin', {
        '/opt/homebrew/bin/php': null,
        '/opt/local/bin/php': null,
        '/data/runtimes/php/8.4.23/.installed': marker('php'),
        '/data/runtimes/php/8.4.23/php': null,
      }),
      () => Promise.resolve('8.4.23'),
    );
    expect(found.map(({ binary, source }) => [binary, source])).toEqual([
      ['/data/runtimes/php/8.4.23/php', 'managed'],
      ['/opt/homebrew/bin/php', 'homebrew'],
      ['/opt/local/bin/php', 'macports'],
    ]);
  });
});

describe('code’s PHP', () => {
  const files = {
    '/data/runtimes/php/8.4.23/.installed': marker('php'),
    '/data/runtimes/php/8.4.23/php': null,
  };

  it('appends the managed PHP after the host’s', () => {
    expect(phpCandidates(search('linux', { ...files, '/usr/bin/php': null }))).toEqual([
      '/usr/bin/php',
      '/data/runtimes/php/8.4.23/php',
    ]);
  });

  // Hunt 7, coordinator call 1: {brand} downloaded and checked its own PHP, so naming it in code.phpBinary needs no
  // "Run a program?" question; any other path still asks.
  it('runs the managed PHP the setting names without asking', async () => {
    const approve = vi.fn(() => Promise.reject(new Error('never asked')));
    const found = await findPhp('/data/runtimes/php/8.4.23/php', approve, {
      search: search('linux', files),
      run: () => Promise.resolve('8.4.23'),
    });
    expect(found).toEqual({ binary: '/data/runtimes/php/8.4.23/php', version: '8.4.23' });
    expect(approve).not.toHaveBeenCalled();
  });

  it('still asks for any PHP the runtimes did not install: beside it, unfinished, elsewhere or another data folder', async () => {
    const others = {
      ...files,
      '/data/runtimes/php/8.4.23/php-cgi': null,
      '/data/runtimes/php/8.5.8/php': null,
      '/opt/homebrew/bin/php': null,
      '/old/runtimes/php/8.4.23/.installed': marker('php'),
      '/old/runtimes/php/8.4.23/php': null,
    };
    for (const setting of [
      '/data/runtimes/php/8.4.23/php-cgi',
      '/data/runtimes/php/8.5.8/php',
      '/opt/homebrew/bin/php',
      '/old/runtimes/php/8.4.23/php',
    ]) {
      const approve = vi.fn(() => Promise.resolve());
      await findPhp(setting, approve, {
        search: search('linux', others),
        run: () => Promise.resolve('8.4.23'),
      });
      expect(approve, setting).toHaveBeenCalledWith({ use: 'php', name: '', program: setting, args: [] });
    }
  });

  it('finds the managed PHP on a machine with none', async () => {
    const approve = () => Promise.reject(new Error('detection never asks'));
    const found = await findPhp('', approve, {
      search: search('linux', files),
      run: (binary) => Promise.resolve(binary === '/data/runtimes/php/8.4.23/php' ? '8.4.23' : null),
    });
    expect(found).toEqual({ binary: '/data/runtimes/php/8.4.23/php', version: '8.4.23' });
  });
});

// Review of #331: on the real file system, a version folder that is a link to a folder elsewhere isn't a managed
// runtime, whatever it holds.
describe('a planted link', () => {
  it('isn’t listed, though the folder it points at has a marker and a php', () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-managed-link-')));
    try {
      const elsewhere = path.join(root, 'elsewhere');
      mkdirSync(elsewhere);
      writeFileSync(path.join(elsewhere, '.installed'), marker('php'));
      writeFileSync(path.join(elsewhere, 'php'), '');
      mkdirSync(path.join(root, 'data', 'runtimes', 'php'), { recursive: true });
      symlinkSync(elsewhere, path.join(root, 'data', 'runtimes', 'php', '8.4.23'));
      const real = {
        platform: process.platform,
        fs: realRuntimeFileSystem,
        managedRoot: path.join(root, 'data'),
      };
      expect(managedBinaries(real, 'php')).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

import { describe, expect, it, vi } from 'vitest';

import type { RuntimeSearch } from '#core/runtimes/candidates';
import { nodeRuntimes, nodeVersion, packageManagerOf } from '#core/runtimes/node';

import { fakeFs } from './fake-fs';

// Local sites design §6.1: the Node runtimes on this machine and the package manager a project uses.

describe('nodeRuntimes', () => {
  it('lists every candidate with its version and source', async () => {
    const nvm = '/Users/ada/.nvm/versions/node';
    const docker = '/Users/ada/bin/node';
    const versions: Record<string, string> = {
      [`${nvm}/v20.11.0/bin/node`]: '20.11.0',
      [`${nvm}/v22.1.0/bin/node`]: '22.1.0',
      '/opt/homebrew/bin/node': '23.0.0',
    };
    const run = vi.fn((binary: string) => Promise.resolve(versions[binary] ?? null));
    const search: RuntimeSearch = {
      platform: 'darwin',
      home: '/Users/ada',
      pathEnv: '/Users/ada/bin',
      env: {},
      fs: fakeFs('darwin', {
        [docker]: '#!/bin/sh\nexec docker run --rm -it node:22 node "$@"\n',
        [`${nvm}/v20.11.0/bin/node`]: null,
        [`${nvm}/v22.1.0/bin/node`]: null,
        [`${nvm}/v18.0.0/bin/node`]: null,
        '/opt/homebrew/bin/node': null,
      }),
    };
    expect(await nodeRuntimes(search, run)).toEqual([
      { binary: docker, version: '', source: 'path', wrapper: 'container', usable: false },
      { binary: `${nvm}/v22.1.0/bin/node`, version: '22.1.0', source: 'nvm', wrapper: null, usable: true },
      { binary: `${nvm}/v20.11.0/bin/node`, version: '20.11.0', source: 'nvm', wrapper: null, usable: true },
      {
        binary: '/opt/homebrew/bin/node',
        version: '23.0.0',
        source: 'homebrew',
        wrapper: null,
        usable: true,
      },
    ]);
    expect(run.mock.calls.map(([binary]) => binary)).not.toContain(docker);
  });
});

describe('nodeVersion', () => {
  it("reads a binary's version without the leading v", async () => {
    expect(await nodeVersion(process.execPath)).toBe(process.versions.node);
  });

  it('is null for a binary that does not run', async () => {
    expect(await nodeVersion('/definitely/not/node')).toBeNull();
  });
});

describe('packageManagerOf', () => {
  it("names the package manager from the project's lockfile", () => {
    expect(packageManagerOf(['package.json', 'package-lock.json'])).toBe('npm');
    expect(packageManagerOf(['pnpm-lock.yaml', 'package.json'])).toBe('pnpm');
    expect(packageManagerOf(['yarn.lock'])).toBe('yarn');
    expect(packageManagerOf(['bun.lock'])).toBe('bun');
    expect(packageManagerOf(['bun.lockb'])).toBe('bun');
  });

  it('is null without a lockfile', () => {
    expect(packageManagerOf([])).toBeNull();
    expect(packageManagerOf(['package.json', 'composer.lock'])).toBeNull();
  });

  // A stray package-lock.json is what `npm install` leaves in a pnpm or yarn project.
  it("prefers another manager's lockfile to npm's", () => {
    expect(packageManagerOf(['package-lock.json', 'pnpm-lock.yaml'])).toBe('pnpm');
    expect(packageManagerOf(['package-lock.json', 'yarn.lock'])).toBe('yarn');
    expect(packageManagerOf(['package-lock.json', 'bun.lockb'])).toBe('bun');
  });
});

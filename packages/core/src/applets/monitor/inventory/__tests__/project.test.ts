import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readProjectInventory } from '../project';
import { INVENTORY_FILE_MAX_BYTES } from '../types';

// Monitor applet design §4.6 step 1, "Project": the local Project's lockfiles, from the top of its folder, only where
// they resolve inside it, at most 16 MiB each; `.env`, `.npmrc` and `auth.json` are never read.

const LOCK = JSON.stringify({
  lockfileVersion: 3,
  packages: {
    'node_modules/axios': { version: '1.6.0', resolved: 'https://registry.npmjs.org/axios/-/a.tgz' },
  },
});
const INSTALLED = JSON.stringify({
  packages: [
    { name: 'laravel/framework', version: 'v11.0.0', 'notification-url': 'https://packagist.org/downloads/' },
  ],
});

describe('a Project’s inventory', () => {
  let root: string;
  let outside: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'suite-monitor-project-'));
    outside = mkdtempSync(path.join(tmpdir(), 'suite-monitor-outside-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('reads the lockfiles there, installed.json instead of composer.lock, and nothing else', async () => {
    mkdirSync(path.join(root, 'vendor', 'composer'), { recursive: true });
    writeFileSync(path.join(root, 'vendor', 'composer', 'installed.json'), INSTALLED);
    writeFileSync(path.join(root, 'composer.lock'), '{ not read');
    writeFileSync(path.join(root, 'package-lock.json'), LOCK);
    writeFileSync(path.join(root, 'requirements.txt'), 'django==4.2.1\n');
    writeFileSync(path.join(root, '.env'), 'APP_KEY=secret');
    writeFileSync(path.join(root, 'auth.json'), '{"http-basic":{}}');
    const files = await readProjectInventory(root);
    expect(
      files.map((file) => [file.file, file.format, file.scope, file.state, file.packages.length]),
    ).toEqual([
      ['vendor/composer/installed.json', 'composerInstalled', 'backend', 'ok', 1],
      ['package-lock.json', 'packageLock', 'frontend', 'ok', 1],
      ['requirements.txt', 'requirements', 'backend', 'ok', 1],
    ]);
  });

  it('never reads a lockfile that links out of the folder, nor one over 16 MiB', async () => {
    writeFileSync(path.join(outside, 'yarn.lock'), '# yarn lockfile v1\n');
    symlinkSync(path.join(outside, 'yarn.lock'), path.join(root, 'yarn.lock'));
    writeFileSync(path.join(root, 'Cargo.lock'), '');
    truncateSync(path.join(root, 'Cargo.lock'), INVENTORY_FILE_MAX_BYTES + 1);
    const files = await readProjectInventory(root);
    expect(files.map((file) => [file.file, file.state])).toEqual([
      ['yarn.lock', 'unreadable'],
      ['Cargo.lock', 'tooLarge'],
    ]);
  });

  it('reads nothing from a folder that is gone', async () => {
    expect(await readProjectInventory(path.join(root, 'gone'))).toEqual([]);
  });
});

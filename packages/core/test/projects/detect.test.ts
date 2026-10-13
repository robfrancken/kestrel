import { cpSync, existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { detectProject } from '../../src/projects/detect';

// Suite integration design §3.1: facts detected from a folder, reading files only.

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url));
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temp copy of a fixture with `env` and `git/` renamed to `.env` and `.git/`. */
function fixture(name: 'laravel' | 'plain-php' | 'node' | 'empty'): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-detect-'));
  made.push(dir);
  cpSync(path.join(FIXTURES, name), dir, { recursive: true });
  if (existsSync(path.join(dir, 'env'))) renameSync(path.join(dir, 'env'), path.join(dir, '.env'));
  if (existsSync(path.join(dir, 'git'))) renameSync(path.join(dir, 'git'), path.join(dir, '.git'));
  return dir;
}

const NOTHING = {
  laravel: false,
  phpConstraint: null,
  nodeEngines: null,
  gitRemote: null,
  defaultBranch: null,
  envDatabase: null,
};

describe('detectProject', () => {
  it('detects a Laravel app with git and a .env database', async () => {
    await expect(detectProject(fixture('laravel'))).resolves.toEqual({
      laravel: true,
      phpConstraint: '^8.2',
      nodeEngines: null,
      gitRemote: 'git@github.com:acme/shop.git',
      defaultBranch: 'main',
      envDatabase: {
        driver: 'mysql',
        host: '127.0.0.1',
        port: 3306,
        database: 'shop',
        username: 'shop_user',
      },
    });
  });

  it('never lets the .env password out', async () => {
    const facts = await detectProject(fixture('laravel'));
    expect(JSON.stringify(facts)).not.toContain('hunter2');
  });

  it('detects plain PHP, and no database from a .env without DB_CONNECTION', async () => {
    await expect(detectProject(fixture('plain-php'))).resolves.toEqual({
      ...NOTHING,
      phpConstraint: '>=7.4',
    });
  });

  it('detects Node engines and a branch name with a slash', async () => {
    await expect(detectProject(fixture('node'))).resolves.toEqual({
      ...NOTHING,
      nodeEngines: '>=20',
      defaultBranch: 'feature/login',
    });
  });

  it('finds nothing in an empty folder or a missing one', async () => {
    await expect(detectProject(fixture('empty'))).resolves.toEqual(NOTHING);
    await expect(detectProject(path.join(tmpdir(), 'suite-detect-does-not-exist'))).resolves.toEqual(NOTHING);
  });

  it('ignores malformed files and a detached HEAD', async () => {
    const dir = fixture('node');
    writeFileSync(path.join(dir, 'package.json'), '{ nope');
    writeFileSync(path.join(dir, 'composer.json'), '[1, 2]');
    writeFileSync(path.join(dir, '.git', 'HEAD'), '4b825dc642cb6eb9a060e54bf8d69288fbee4904\n');
    writeFileSync(path.join(dir, '.env'), 'DB_CONNECTION=pgsql\nDB_PORT=not-a-port\n');
    await expect(detectProject(dir)).resolves.toEqual({
      ...NOTHING,
      envDatabase: { driver: 'pgsql', host: null, port: null, database: null, username: null },
    });
  });
});

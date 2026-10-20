import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ensureFolderInside, resolveInside } from '#core/util/inside-root';

// What a repository ships (the project file, the shared scratchpads) is used only inside the Project folder (ROB-90).

let root: string;
let elsewhere: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'inside-root-')));
  elsewhere = realpathSync(mkdtempSync(path.join(tmpdir(), 'inside-root-other-')));
});
afterEach(() => {
  for (const dir of [root, elsewhere]) rmSync(dir, { recursive: true, force: true });
});

const errors = {
  create: (code: string) => new Error(`create ${code}`),
  outside: () => new Error('outside'),
};

function symlinkOrSkip(target: string, at: string, skip: (note: string) => void): void {
  try {
    symlinkSync(target, at);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') skip('symlinks need a privilege here');
    else throw error;
  }
}

describe('resolveInside', () => {
  it('tells inside, missing and a link that leads out of the Project folder apart', async ({ skip }) => {
    mkdirSync(path.join(root, 'in'));
    expect(await resolveInside(root, path.join(root, 'in'))).toEqual({
      state: 'inside',
      real: path.join(root, 'in'),
    });
    expect(await resolveInside(root, path.join(root, 'gone', 'x'))).toEqual({ state: 'missing' });
    symlinkOrSkip(elsewhere, path.join(root, 'out'), skip);
    expect(await resolveInside(root, path.join(root, 'out'))).toEqual({ state: 'outside' });
    expect(await resolveInside(root, path.join(root, 'out', 'x'))).toEqual({ state: 'missing' });
  });

  it('allows a link that stays inside', async ({ skip }) => {
    mkdirSync(path.join(root, 'real'));
    symlinkOrSkip(path.join(root, 'real'), path.join(root, 'alias'), skip);
    expect(await resolveInside(root, path.join(root, 'alias'))).toEqual({
      state: 'inside',
      real: path.join(root, 'real'),
    });
  });
});

describe('ensureFolderInside', () => {
  it('creates each segment and returns the folder', async () => {
    expect(await ensureFolderInside(root, ['.app', 'code'], errors)).toBe(path.join(root, '.app', 'code'));
    expect(existsSync(path.join(root, '.app', 'code'))).toBe(true);
  });

  it('refuses a segment that links out, and creates nothing there', async ({ skip }) => {
    symlinkOrSkip(elsewhere, path.join(root, '.app'), skip);
    await expect(ensureFolderInside(root, ['.app', 'code'], errors)).rejects.toThrow('outside');
    expect(existsSync(path.join(elsewhere, 'code'))).toBe(false);
  });
});

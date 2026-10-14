import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  customId,
  fileStemOf,
  listThemeFiles,
  slugifyThemeName,
  themeFilePath,
  themesDir,
} from '../../src/themes/paths';

const fsCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const counted =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      fsCalls.count++;
      return fn(...args);
    };
  return {
    ...real,
    realpath: counted(real.realpath),
    lstat: counted(real.lstat),
    stat: counted(real.stat),
    readdir: counted(real.readdir),
  };
});

// Theming design §5: custom theme files live directly in <dataFolder>/themes/, and no id, file name or symlink may
// lead outside it.

let root: string;
let dir: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-themes-')));
  dir = path.join(root, 'themes');
  mkdirSync(dir);
  fsCalls.count = 0;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Creates a symlink, or skips the test where the OS refuses (Windows without the privilege). */
function symlinkOrSkip(target: string, at: string, skip: (note: string) => void): void {
  try {
    symlinkSync(target, at);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') skip('symlinks need a privilege here');
    else throw error;
  }
}

describe('themesDir', () => {
  it('is the themes folder inside the data folder', () => {
    expect(themesDir({ dataDir: '/data', tempDir: '/tmp', logsDir: '/logs' })).toBe(
      path.join('/data', 'themes'),
    );
  });
});

describe('slugifyThemeName', () => {
  it('keeps lower-case letters, digits and single dashes', () => {
    expect(slugifyThemeName('Monokai Pro (Filter Spectrum)')).toBe('monokai-pro-filter-spectrum');
  });

  it('folds accents and trims dashes at the ends', () => {
    expect(slugifyThemeName('  Café — Noir!  ')).toBe('cafe-noir');
  });

  it('is at most 64 characters and never ends with a dash', () => {
    const slug = slugifyThemeName(`${'a'.repeat(63)} b`);
    expect(slug.length).toBeLessThanOrEqual(64);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('is never empty', () => {
    expect(slugifyThemeName('***')).toBe('theme');
    expect(slugifyThemeName('')).toBe('theme');
  });
});

describe('ids', () => {
  it('maps a file stem to its id and back', () => {
    expect(customId('midnight')).toBe('custom:midnight');
    expect(fileStemOf('custom:midnight')).toBe('midnight');
  });

  it('has no file stem for built-ins or names that could be a path', () => {
    expect(fileStemOf('nord')).toBeNull();
    expect(fileStemOf('custom:a/b')).toBeNull();
    expect(fileStemOf('custom:a\\b')).toBeNull();
    expect(fileStemOf('custom:..')).toBeNull();
    expect(fileStemOf('custom:.hidden')).toBeNull();
    expect(fileStemOf('custom:')).toBeNull();
  });
});

describe('themeFilePath', () => {
  it('is <stem>.json inside the folder', async () => {
    expect(await themeFilePath(dir, 'midnight')).toBe(path.join(dir, 'midnight.json'));
    expect(fsCalls.count).toBeGreaterThan(0); // the spy sees file-system calls
  });

  it('refuses stems with separators or dot-dot without touching the file system', async () => {
    for (const stem of ['..', '../evil', 'a/b', 'a\\b', '/etc/passwd', '.hidden', '', 'x'.repeat(65)]) {
      expect(await themeFilePath(dir, stem)).toBeNull();
    }
    expect(fsCalls.count).toBe(0);
  });

  it('refuses names Windows reserves for devices', async () => {
    expect(await themeFilePath(dir, 'con')).toBeNull();
    expect(await themeFilePath(dir, 'NUL')).toBeNull();
    expect(await themeFilePath(dir, 'lpt1')).toBeNull();
  });

  it('refuses a symlink that points outside the folder', async ({ skip }) => {
    const secret = path.join(root, 'config');
    writeFileSync(secret, 'Host *');
    symlinkOrSkip(secret, path.join(dir, 'evil.json'), skip);
    expect(await themeFilePath(dir, 'evil')).toBeNull();
  });

  it('refuses a dangling symlink', async ({ skip }) => {
    symlinkOrSkip(path.join(root, 'gone.json'), path.join(dir, 'dangling.json'), skip);
    expect(await themeFilePath(dir, 'dangling')).toBeNull();
  });

  it('accepts a symlink to another file in the folder', async ({ skip }) => {
    writeFileSync(path.join(dir, 'a.json'), '{}');
    symlinkOrSkip(path.join(dir, 'a.json'), path.join(dir, 'b.json'), skip);
    expect(await themeFilePath(dir, 'b')).toBe(path.join(dir, 'b.json'));
  });

  it('resolves the folder itself when it is a symlink', async ({ skip }) => {
    const linked = path.join(root, 'linked');
    symlinkOrSkip(dir, linked, skip);
    expect(await themeFilePath(linked, 'midnight')).toBe(path.join(dir, 'midnight.json'));
  });
});

describe('listThemeFiles', () => {
  it('lists nothing for a missing folder', async () => {
    expect(await listThemeFiles(path.join(root, 'missing'))).toEqual([]);
  });

  it('lists the .json files with their sizes, big ones included', async () => {
    writeFileSync(path.join(dir, 'midnight.json'), '{}');
    writeFileSync(path.join(dir, 'huge.json'), 'x'.repeat(300 * 1024));
    writeFileSync(path.join(dir, 'notes.txt'), 'hi');
    writeFileSync(path.join(dir, '.hidden.json'), '{}');
    mkdirSync(path.join(dir, 'folder.json'));
    expect(await listThemeFiles(dir)).toEqual([
      { stem: 'huge', path: path.join(dir, 'huge.json'), size: 300 * 1024 },
      { stem: 'midnight', path: path.join(dir, 'midnight.json'), size: 2 },
    ]);
  });

  it('leaves out symlinks that point outside the folder', async ({ skip }) => {
    const secret = path.join(root, 'config');
    writeFileSync(secret, 'Host *');
    symlinkOrSkip(secret, path.join(dir, 'evil.json'), skip);
    writeFileSync(path.join(dir, 'a.json'), '{}');
    symlinkOrSkip(path.join(dir, 'a.json'), path.join(dir, 'b.json'), skip);
    expect((await listThemeFiles(dir)).map((file) => file.stem)).toEqual(['a', 'b']);
  });
});

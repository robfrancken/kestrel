import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { CUSTOM_THEME_PREFIX, isCustomThemeName } from '@suite/contracts';

import type { CorePaths } from '../services';
import { errnoCode } from './util';

// Theming design §5: custom themes are `<dataFolder>/themes/<name>.json`. A name reaches the file system only after
// it passes CUSTOM_THEME_NAME_PATTERN (no separators, no leading dot, no `..`), and the real path of every file must
// sit directly inside the real path of the folder, so neither an id nor a symlink can lead outside it.

const EXTENSION = '.json';
const SLUG_MAX = 64;
/** Names Windows keeps for devices, with or without an extension. */
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;

export function themesDir(paths: CorePaths): string {
  return path.join(paths.dataDir, 'themes');
}

/** A file name stem from a theme's name: lower case, `a-z`, `0-9` and single dashes, at most 64, never empty. */
export function slugifyThemeName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, SLUG_MAX)
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'theme' : slug;
}

export function customId(fileStem: string): `custom:${string}` {
  return `${CUSTOM_THEME_PREFIX}${fileStem}`;
}

/** The file stem of a custom theme id; null for built-ins and for names that could be a path. */
export function fileStemOf(id: string): string | null {
  if (!id.startsWith(CUSTOM_THEME_PREFIX)) return null;
  const stem = id.slice(CUSTOM_THEME_PREFIX.length);
  return isCustomThemeName(stem) ? stem : null;
}

const isSafeStem = (stem: string): boolean => isCustomThemeName(stem) && !RESERVED.test(stem);

/** The stem of a theme file's name (`<stem>.json` with a safe stem), or null for any other file. */
export function themeStemOf(fileName: string): string | null {
  if (!fileName.endsWith(EXTENSION)) return null;
  const stem = fileName.slice(0, -EXTENSION.length);
  return isSafeStem(stem) ? stem : null;
}

/** `real` when it sits directly inside `realDir`. */
const inside = (realDir: string, real: string): boolean => path.dirname(real) === realDir;

/**
 * Absolute path of `<stem>.json` inside the folder, or null when it would escape it: a stem that isn't a safe name,
 * a symlink to anywhere outside the folder, or a dangling symlink. A file that doesn't exist yet is fine (saving).
 */
export async function themeFilePath(dir: string, stem: string): Promise<string | null> {
  if (!isSafeStem(stem)) return null;
  let realDir: string;
  try {
    realDir = await realpath(dir);
  } catch {
    return null;
  }
  const file = path.join(realDir, `${stem}${EXTENSION}`);
  try {
    return inside(realDir, await realpath(file)) ? file : null;
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') return null;
  }
  // Missing, or a symlink whose target is missing: only the first may be written.
  try {
    await lstat(file);
    return null;
  } catch (error) {
    return errnoCode(error) === 'ENOENT' ? file : null;
  }
}

/**
 * The `*.json` files in the folder that are regular files, or symlinks to regular files in the folder, by stem.
 * Sizes are reported, not checked: the caller skips files over THEME_FILE_MAX_BYTES without reading them.
 */
export async function listThemeFiles(dir: string): Promise<{ stem: string; path: string; size: number }[]> {
  let realDir: string;
  let names: string[];
  try {
    realDir = await realpath(dir);
    names = await readdir(realDir);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return [];
    throw error;
  }
  const files: { stem: string; path: string; size: number }[] = [];
  for (const name of names.sort()) {
    const stem = themeStemOf(name);
    if (stem === null) continue;
    const file = path.join(realDir, name);
    try {
      const real = await realpath(file);
      if (!inside(realDir, real)) continue;
      const info = await stat(real);
      if (info.isFile()) files.push({ stem, path: file, size: info.size });
    } catch {
      // Removed while listing, or a dangling symlink: not a theme.
    }
  }
  return files;
}

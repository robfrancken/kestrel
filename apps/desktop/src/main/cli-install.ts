import { constants } from 'node:fs';
import { access, lstat, mkdir, readlink, symlink, unlink } from 'node:fs/promises';
import path from 'node:path';

// macOS "Install Command-Line Tool…" (CONN-10): like VS Code's `code`, a symlink on the PATH to the launcher inside
// the app bundle (build/cli/launcher.sh). /usr/local/bin first; ~/.local/bin when that isn't writable, as on a new
// Mac where it doesn't exist and only an administrator could create it. Windows and Linux installers put the command
// on the PATH themselves.

export interface CliOptions {
  /** The bundled launcher: `<app>.app/Contents/Resources/bin/<name>`. */
  launcher: string;
  /** The command's name, `brand.executableName`. */
  name: string;
  /** Folders to try, in order; the last is created when missing. */
  dirs: readonly string[];
}

/** Where the command goes: /usr/local/bin, else ~/.local/bin. */
export function cliDirs(home: string): string[] {
  return ['/usr/local/bin', path.join(home, '.local', 'bin')];
}

async function writable(dir: string): Promise<boolean> {
  try {
    await access(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function linkTarget(file: string): Promise<string | null | undefined> {
  try {
    const stats = await lstat(file);
    return stats.isSymbolicLink() ? await readlink(file) : null;
  } catch {
    return undefined;
  }
}

/** A link to the launcher of this or any other copy of the app, such as one that has since moved. */
const isOurs = (target: string, options: CliOptions): boolean =>
  target === options.launcher ||
  target.endsWith(`${path.sep}${path.join('Contents', 'Resources', 'bin', options.name)}`);

/**
 * Links the launcher into the first writable folder, replacing an earlier link there. Never overwrites a file that
 * isn't a link. `fallback` is true when it went somewhere other than the first folder.
 */
export async function installCli(options: CliOptions): Promise<{ path: string; fallback: boolean }> {
  for (const [index, dir] of options.dirs.entries()) {
    if (index === options.dirs.length - 1) await mkdir(dir, { recursive: true }).catch(() => undefined);
    if (!(await writable(dir))) continue;
    const file = path.join(dir, options.name);
    const existing = await linkTarget(file);
    if (existing === null) throw new Error(`${file} already exists and is not a link; remove it first.`);
    if (existing !== undefined) await unlink(file);
    await symlink(options.launcher, file);
    return { path: file, fallback: index > 0 };
  }
  throw new Error(`None of these folders is writable: ${options.dirs.join(', ')}`);
}

/** Removes every link to the app's launcher from the folders; `failed` lists the ones it wasn't allowed to remove. */
export async function uninstallCli(options: CliOptions): Promise<{ removed: string[]; failed: string[] }> {
  const removed: string[] = [];
  const failed: string[] = [];
  for (const dir of options.dirs) {
    const file = path.join(dir, options.name);
    const target = await linkTarget(file);
    if (typeof target !== 'string' || !isOurs(target, options)) continue;
    try {
      await unlink(file);
      removed.push(file);
    } catch {
      failed.push(file);
    }
  }
  return { removed, failed };
}

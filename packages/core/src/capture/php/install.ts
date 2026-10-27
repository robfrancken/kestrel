import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { readTextNoFollow } from '#core/files/read';
import { CAPTURE_PHP_SOURCES } from './sources';

// The hook's PHP files on disk (capture and snapshot design §4.3, WP 13.20c; the coordinator's approval note): PHP
// needs them as files, under <dataDir>/capture/php/, beside the ini file that points `auto_prepend_file` at the
// prepend. A site's own code runs as the user and could edit them between runs, so they are rewritten from the bundle
// at every core start, and checked against the bundle by SHA-256 each time `sites` is about to hand them to PHP. Each
// file is written to a temporary name and renamed over the old one, so a PHP starting meanwhile finds the old file or
// the new, never none; a link in its place is replaced, not followed. Anything else in the hook's folders is removed,
// and a check requires exactly the expected files: a stray ini file there would load into every hooked process. A file
// that differs is written again once; if it still differs, nothing is hooked.

const FILE_MAX_BYTES = 1024 * 1024;

export interface CapturePhp {
  /** The prepend, for `-d auto_prepend_file=…`. */
  prepend: string;
  /** The folder of the ini file that sets it, for PHP_INI_SCAN_DIR. */
  iniDir: string;
}

export const capturePhpDir = (dataDir: string): string => path.join(dataDir, 'capture', 'php');

/** Every file the hook needs, by its path under the folder: the bundle's PHP, and the ini file naming the prepend. */
function wanted(dataDir: string): Map<string, string> {
  const dir = capturePhpDir(dataDir);
  const files = new Map([...CAPTURE_PHP_SOURCES].map(([name, text]) => [path.join(dir, name), text]));
  // An ini value in double quotes: a path with spaces, or Windows' backslashes, is read as it is.
  const prepend = path.join(dir, 'prepend.php');
  files.set(path.join(dir, 'ini', 'suite-capture.ini'), `auto_prepend_file="${prepend}"\n`);
  return files;
}

/** The hook's folders, each with the names it must hold: the PHP files and `ini/`, then the ini file. */
function folders(dataDir: string): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const file of wanted(dataDir).keys()) {
    const dir = path.dirname(file);
    found.set(dir, (found.get(dir) ?? new Set()).add(path.basename(file)));
  }
  const ini = path.join(capturePhpDir(dataDir), 'ini');
  found.get(capturePhpDir(dataDir))?.add(path.basename(ini));
  return found;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** A real folder of its own, 0700: one that is a link, or anything but a folder, is removed first. */
async function ownFolder(dir: string): Promise<void> {
  const found = await lstat(dir).catch(() => null);
  if (found !== null && !found.isDirectory()) await rm(dir, { force: true });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

/** Writes every file afresh, each renamed over the old one, and removes anything else in the hook's folders. */
export async function installCapturePhp(dataDir: string): Promise<void> {
  for (const dir of [path.dirname(capturePhpDir(dataDir)), ...folders(dataDir).keys()]) await ownFolder(dir);
  for (const [file, text] of wanted(dataDir)) {
    const temporary = path.join(
      path.dirname(file),
      `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`,
    );
    // Created exclusively, then renamed: a link at either name is replaced, never written through.
    await writeFile(temporary, text, { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  }
  for (const [dir, names] of folders(dataDir))
    for (const name of await readdir(dir))
      if (!names.has(name)) await rm(path.join(dir, name), { force: true, recursive: true });
}

const installs = new Map<string, Promise<void>>();

/** Core start: rewrites the files, and has every check in the meantime wait for it (review of #359). */
export function startCaptureInstall(dataDir: string): Promise<void> {
  const run = installCapturePhp(dataDir).finally(() => {
    if (installs.get(dataDir) === run) installs.delete(dataDir);
  });
  installs.set(dataDir, run);
  return run;
}

/** Whether the hook's folders hold exactly its files, each the bundle's, read without following a link. */
async function intact(dataDir: string): Promise<boolean> {
  for (const [dir, names] of folders(dataDir)) {
    const found = await readdir(dir).catch(() => null);
    if (found === null || found.length !== names.size || !found.every((name) => names.has(name)))
      return false;
  }
  for (const [file, text] of wanted(dataDir)) {
    const found = await readTextNoFollow(file, FILE_MAX_BYTES);
    if (found === null || sha256(found) !== sha256(text)) return false;
  }
  return true;
}

/**
 * The hook's paths once every file is the bundle's (written again once if not), else null: nothing is hooked. A data
 * folder whose path has a quote, a `$` or a line break gets no hook either: PHP's ini reader treats those specially.
 */
export async function verifiedCapturePhp(dataDir: string): Promise<CapturePhp | null> {
  if (/["$\r\n]/.test(capturePhpDir(dataDir))) return null;
  await installs.get(dataDir)?.catch(() => undefined);
  if (!(await intact(dataDir))) {
    await installCapturePhp(dataDir).catch(() => undefined);
    if (!(await intact(dataDir))) return null;
  }
  const dir = capturePhpDir(dataDir);
  return { prepend: path.join(dir, 'prepend.php'), iniDir: path.join(dir, 'ini') };
}

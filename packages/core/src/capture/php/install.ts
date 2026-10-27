import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { readTextNoFollow } from '#core/files/read';
import { CAPTURE_PHP_SOURCES } from './sources';

// The hook's PHP files on disk (capture and snapshot design §4.3, WP 13.20c; the coordinator's approval note): PHP
// needs them as files, under <dataDir>/capture/php/, beside the ini file that points `auto_prepend_file` at the
// prepend. A site's own code runs as the user and could edit them between runs, so they are rewritten from the bundle
// at every core start, and checked against the bundle by SHA-256 each time `sites` is about to hand them to PHP. A
// file that differs is written again once; if it still differs, nothing is hooked. Files are replaced, never written
// through: a link someone left in their place is removed, not followed.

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

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** A real folder of its own, 0700: one that is a link, or anything but a folder, is removed first. */
async function ownFolder(dir: string): Promise<void> {
  const found = await lstat(dir).catch(() => null);
  if (found !== null && !found.isDirectory()) await rm(dir, { force: true });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

/** Writes every file afresh: core start, and a check that found one changed. */
export async function installCapturePhp(dataDir: string): Promise<void> {
  const files = wanted(dataDir);
  const folders = [
    path.dirname(capturePhpDir(dataDir)),
    ...new Set([...files.keys()].map((file) => path.dirname(file))),
  ];
  for (const dir of folders) await ownFolder(dir);
  for (const [file, text] of files) {
    // Removed first, then created exclusively: a link in its place is never written through.
    await rm(file, { force: true, recursive: true });
    await writeFile(file, text, { mode: 0o600, flag: 'wx' });
  }
}

/** Whether every file on disk is the bundle's, read without following a link. */
async function intact(dataDir: string): Promise<boolean> {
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
  if (!(await intact(dataDir))) {
    await installCapturePhp(dataDir).catch(() => undefined);
    if (!(await intact(dataDir))) return null;
  }
  const dir = capturePhpDir(dataDir);
  return { prepend: path.join(dir, 'prepend.php'), iniDir: path.join(dir, 'ini') };
}

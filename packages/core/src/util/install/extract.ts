import { constants, createWriteStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import * as tar from 'tar';
import yauzl from 'yauzl';

import { childEnv } from '#core/runtimes/env';
import { spawn } from '../host';
import { resolveInside } from '../inside-root';
import { InstallError } from './errors';
import { isInsidePath, type ArchiveKind } from './paths';

// Unpacking a verified download (sites Phase 3 plan §3.1.3 step 5; shared with WP 5.2's driver installs since its PR 2).
// Nothing may land outside the folder: an archive with an absolute name, a `..` segment, a backslash, a hard link, a
// device, a FIFO, a socket, a link that leaves the folder, too many entries or too many bytes is refused whole
// (`unsafeArchive`). With `refuseCaseCollisions` (drivers), so are two names that are one on a case-insensitive file
// system. Every entry of a tar or a zip is checked before one byte of it is written; then every link is resolved on
// disk (a chain of links can leave the folder though each stays inside as text), and every file is left user-only,
// keeping only an execute bit, with setuid, setgid and sticky cleared. A bare executable (`binary`) is copied in under
// the plain name it is given. Errors say why in fixed words: a library's message can hold a path on this computer.

export interface ExtractOptions {
  archive: ArchiveKind;
  strip: number;
  unpackedMax: number;
  maxEntries?: number;
  /**
   * Refuse two entries whose paths, or any of their folders, are equal once folded (NFC, then lower case): one file on
   * macOS and Windows, so one could replace the other as the archive unpacks. Drivers set it; runtimes don't, as their
   * archives can hold such names on purpose (terminfo's `E/` and `e/`).
   */
  refuseCaseCollisions?: boolean;
  /** `binary`: the name the executable is saved as in the folder, with no folder of its own. */
  bin?: string;
}

export interface ExtractDeps {
  /** Decompresses a .tar.xz into a plain tar at `out`, stopping past `maxBytes` (default: the system's `xz -dc`). */
  unxz?: (archive: string, out: string, maxBytes: number, signal?: AbortSignal) => Promise<void>;
  /** The `xz` the default unxz runs. */
  xzBinary?: string;
}

const MAX_ENTRIES = 50_000;

const unsafe = (why: string): InstallError =>
  new InstallError('unsafeArchive', `The download is unsafe to unpack: ${why}`);

/** An entry's path once `strip` leading folders are gone; null when nothing is left (the entry is skipped). */
function stripped(name: string, strip: number): string | null {
  const segments = name.split('/').filter((segment) => segment !== '' && segment !== '.');
  return segments.length > strip ? segments.slice(strip).join('/') : null;
}

/** Whether a symlink at `at` (stripped, relative) pointing to `target` stays inside the folder. */
function linkStaysInside(at: string, target: string): boolean {
  if (
    target === '' ||
    target.includes('\\') ||
    target.includes('\0') ||
    target.startsWith('/') ||
    /^[A-Za-z]:/.test(target)
  )
    return false;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(at), target));
  return resolved !== '..' && !resolved.startsWith('../');
}

/**
 * A check of each path for a second spelling of a name already seen, folded (NFC, then upper and lower case, as file
 * systems fold: `ſ` is `s`, `ı` is `i`, `ς` is `σ`; review of #491), its folders included: `A/x` and `a/y` collide on
 * `A` and `a`. Answers the problem, or null.
 */
function caseCollisions(): (name: string) => string | null {
  const seen = new Map<string, string>();
  return (name) => {
    const parts = name.split('/');
    for (let end = 1; end <= parts.length; end++) {
      const spelled = parts.slice(0, end).join('/');
      const folded = spelled.normalize('NFC').toUpperCase().toLowerCase();
      const before = seen.get(folded);
      if (before === undefined) seen.set(folded, spelled);
      else if (before !== spelled) return `${before} and ${spelled} are one name on some systems`;
    }
    return null;
  };
}

const TAR_KINDS = new Set(['File', 'OldFile', 'ContiguousFile', 'Directory', 'SymbolicLink']);

/** Lists the tar and checks every entry; nothing is written. */
async function checkTar(file: string, options: ExtractOptions): Promise<void> {
  const maxEntries = options.maxEntries ?? MAX_ENTRIES;
  let problem: string | null = null;
  let entries = 0;
  let bytes = 0;
  const collides = options.refuseCaseCollisions ? caseCollisions() : null;
  try {
    await tar.t({
      file,
      strict: true,
      onReadEntry: (entry) => {
        if (problem !== null) return;
        entries += 1;
        bytes += entry.size;
        const name = entry.path;
        const at = stripped(name.replace(/\/+$/, ''), options.strip);
        if (!TAR_KINDS.has(entry.type)) problem = `${name} is a ${entry.type}`;
        else if (!isInsidePath(name.replace(/\/+$/, '') || '.'))
          problem = `${name} points outside the folder`;
        else if (entry.type === 'SymbolicLink' && (at === null || !linkStaysInside(at, entry.linkpath ?? '')))
          problem = `${name} links outside the folder`;
        else if (entries > maxEntries) problem = `more than ${maxEntries} entries`;
        else if (bytes > options.unpackedMax) problem = `more than ${options.unpackedMax} bytes unpacked`;
        else if (collides && at !== null) problem = collides(at);
      },
    });
  } catch {
    throw unsafe('it isn’t a tar archive');
  }
  if (problem !== null) throw unsafe(problem);
  if (entries === 0) throw unsafe('an empty archive');
}

async function extractTar(file: string, dest: string, options: ExtractOptions): Promise<void> {
  await checkTar(file, options);
  try {
    await tar.x({
      file,
      cwd: dest,
      strip: options.strip,
      strict: true,
      preservePaths: false,
      preserveOwner: false,
    });
  } catch {
    throw unsafe('it didn’t unpack');
  }
}

/** The system's `xz -dc`, its output capped at `maxBytes`. */
function systemUnxz(binary: string) {
  return async (archive: string, out: string, maxBytes: number, signal?: AbortSignal): Promise<void> => {
    const child = spawn(binary, ['-dc', '--', archive], {
      env: childEnv(),
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      signal,
    });
    const started = new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', (error: NodeJS.ErrnoException) =>
        reject(
          error.code === 'ENOENT'
            ? new InstallError('extractorMissing', 'xz is needed to unpack this download')
            : unsafe('xz didn’t start'),
        ),
      );
    });
    await started;
    let written = 0;
    const cap = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        written += chunk.length;
        done(written > maxBytes ? unsafe(`more than ${maxBytes} bytes unpacked`) : null, chunk);
      },
    });
    const exited = new Promise<number | null>((resolve) => child.once('close', resolve));
    try {
      await pipeline(child.stdout, cap, createWriteStream(out, { flags: 'wx', mode: 0o600 }));
    } catch (error) {
      child.kill();
      throw error instanceof InstallError ? error : unsafe('xz failed');
    }
    if ((await exited) !== 0) throw unsafe('xz failed');
  };
}

/** A zip entry's unix file kind (S_IFMT); 0 when the archive wrote none (a Windows zip). */
const zipKind = (entry: yauzl.Entry): number => (entry.externalFileAttributes >>> 16) & 0o170000;
const ZIP_LINK = 0o120000;
const ZIP_FILE = 0o100000;
const ZIP_FOLDER = 0o040000;
const zipExecutable = (entry: yauzl.Entry): boolean => ((entry.externalFileAttributes >>> 16) & 0o111) !== 0;

/** Reads the zip's whole listing and checks every entry; nothing is written. */
async function checkZip(zip: yauzl.ZipFile, options: ExtractOptions): Promise<yauzl.Entry[]> {
  const maxEntries = options.maxEntries ?? MAX_ENTRIES;
  if (zip.entryCount > maxEntries) throw unsafe(`more than ${maxEntries} entries`);
  const collides = options.refuseCaseCollisions ? caseCollisions() : null;
  const entries: yauzl.Entry[] = [];
  let bytes = 0;
  await new Promise<void>((resolve, reject) => {
    zip.on('error', () => reject(unsafe('it didn’t unpack')));
    zip.on('end', resolve);
    zip.on('entry', (entry: yauzl.Entry) => {
      const name = entry.fileName.replace(/\/+$/, '');
      const kind = zipKind(entry);
      bytes += entry.uncompressedSize;
      const at = stripped(name, options.strip);
      const problem = !isInsidePath(name || '.')
        ? `${entry.fileName} points outside the folder`
        : kind === ZIP_LINK
          ? `${entry.fileName} is a link`
          : kind !== 0 && kind !== ZIP_FILE && kind !== ZIP_FOLDER
            ? `${name} isn’t a file or a folder`
            : bytes > options.unpackedMax
              ? `more than ${options.unpackedMax} bytes unpacked`
              : collides && at !== null
                ? collides(at)
                : null;
      if (problem !== null) return reject(unsafe(problem));
      entries.push(entry);
      zip.readEntry();
    });
    zip.readEntry();
  });
  return entries;
}

async function extractZip(file: string, dest: string, options: ExtractOptions): Promise<void> {
  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.openPromise(file, {
      lazyEntries: true,
      autoClose: false,
      validateEntrySizes: true,
      strictFileNames: true,
    });
  } catch {
    throw unsafe('it isn’t a zip archive');
  }
  try {
    for (const entry of await checkZip(zip, options)) {
      const at = stripped(entry.fileName.replace(/\/+$/, ''), options.strip);
      if (at === null) continue;
      const target = path.join(dest, at);
      if (entry.fileName.endsWith('/') || zipKind(entry) === ZIP_FOLDER)
        await mkdir(target, { recursive: true, mode: 0o700 });
      else {
        await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        const stream = await zip.openReadStreamPromise(entry);
        await pipeline(
          stream,
          createWriteStream(target, { flags: 'wx', mode: zipExecutable(entry) ? 0o700 : 0o600 }),
        );
      }
    }
  } catch (error) {
    throw error instanceof InstallError ? error : unsafe('it didn’t unpack');
  } finally {
    zip.close();
  }
}

/** A bare executable: copied in under its name, which can't hold a folder, within the byte cap; then executable. */
async function placeBinary(file: string, dest: string, options: ExtractOptions): Promise<void> {
  const name = options.bin;
  if (name === undefined || !isInsidePath(name) || name.includes('/'))
    throw unsafe('no plain name to save it as');
  if ((await stat(file)).size > options.unpackedMax) throw unsafe(`more than ${options.unpackedMax} bytes`);
  const target = path.join(dest, name);
  await copyFile(file, target, constants.COPYFILE_EXCL);
  await chmod(target, 0o700);
}

/**
 * Every file user-only with only its execute bit kept, folders 0700, and each link resolved on disk, through every
 * link it passes: one that doesn't resolve (missing, a loop), or lands outside `dest`, is refused.
 */
async function normalise(dest: string, dir = dest): Promise<void> {
  for (const name of await readdir(dir)) {
    const file = path.join(dir, name);
    const info = await lstat(file);
    if (info.isSymbolicLink()) {
      const resolved = await resolveInside(dest, file).catch(() => null);
      if (resolved?.state !== 'inside') throw unsafe(`${name} links outside the folder`);
    } else if (info.isDirectory()) {
      await chmod(file, 0o700);
      await normalise(dest, file);
    } else if (info.isFile()) await chmod(file, info.mode & 0o111 ? 0o700 : 0o600);
    else throw unsafe(`${name} isn’t a file, a folder or a link`);
  }
}

/** Unpacks `file` into `dest` (created), refusing anything that could land outside it. */
export async function extractArchive(
  file: string,
  dest: string,
  options: ExtractOptions,
  deps: ExtractDeps = {},
  signal?: AbortSignal,
): Promise<void> {
  await mkdir(dest, { recursive: true, mode: 0o700 });
  if (options.archive === 'binary') await placeBinary(file, dest, options);
  else if (options.archive === 'zip') await extractZip(file, dest, options);
  else if (options.archive === 'tar.gz') await extractTar(file, dest, options);
  else {
    const plain = `${file}.tar`;
    try {
      await (deps.unxz ?? systemUnxz(deps.xzBinary ?? 'xz'))(file, plain, options.unpackedMax, signal);
      await extractTar(plain, dest, options);
    } finally {
      await rm(plain, { force: true });
    }
  }
  await normalise(await realpath(dest));
}

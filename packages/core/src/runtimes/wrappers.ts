import { closeSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';

import type { RuntimeWrapper } from '@suite/contracts';

import { realFileSystem, type ToolFileSystem } from '#core/util/which';

// Local sites design §6.1: a candidate that is a script running PHP (or Node) in a container or VM is a wrapper, listed
// and never used to serve (D11): a server inside Lerd's container isn't reachable on the host's loopback port. Herd's
// `php` and `php.bat` only pick one of Herd's own binaries, so they resolve to it. Only a file's first 4 KB is read.

export interface RuntimeFileSystem extends ToolFileSystem {
  /** The file's first `bytes` bytes (fewer when it is shorter); null when it can't be read. */
  head: (file: string, bytes: number) => Buffer | null;
  /** Whether `dir` is a folder itself, by lstat: false for a link to one, or nothing there. */
  isRealFolder: (dir: string) => boolean;
  /**
   * The file `file` leads to through its links, or null when it can't be read; absent, paths compare as written. Two
   * paths to one program (Homebrew's bin link and its keg) are listed once (hunt 7 S9).
   */
  realPath?: (file: string) => string | null;
}

export const realRuntimeFileSystem: RuntimeFileSystem = {
  ...realFileSystem,
  head: (file, bytes) => {
    let fd: number | undefined;
    try {
      fd = openSync(file, 'r');
      const buffer = Buffer.alloc(bytes);
      return buffer.subarray(0, readSync(fd, buffer, 0, bytes, 0));
    } catch {
      return null;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  },
  isRealFolder: (dir) => {
    try {
      return lstatSync(dir).isDirectory();
    } catch {
      return false;
    }
  },
  realPath: (file) => {
    try {
      return realpathSync(file);
    } catch {
      return null;
    }
  },
};

/** The program `binary` is, for telling two paths to one program apart from two programs. */
export const programFile = (binary: string, fs: RuntimeFileSystem): string => fs.realPath?.(binary) ?? binary;

/** How much of a candidate is read to classify it. */
export const SCRIPT_HEAD_BYTES = 4096;

/**
 * What a candidate is: a binary (run it), a wrapper (never run), Herd's shim resolved to the binary it picks (run that),
 * or another script (POSIX runs it through its `#!` line; a `.bat` or `.cmd` needs a shell, so it is never run).
 */
export type ScriptClass =
  | { kind: 'binary' }
  | { kind: 'wrapper'; wrapper: RuntimeWrapper }
  | { kind: 'shim'; binary: string }
  | { kind: 'script' };

/** Comment lines: `#` in a shell script, `rem` and `::` in a batch file. */
const COMMENT = /^\s*(?:#|@?rem\b|::)/i;

/** What a wrapper's command line runs, in the order they are tried: Sail runs Docker, so it comes first. */
const WRAPPERS: ReadonlyArray<readonly [RuntimeWrapper, RegExp]> = [
  // `lerd php`, or Lerd's own `exec "$LERD" php "$@"`; its node, npm, npx and composer shims too, which start Lerd's
  // containers when they run.
  ['lerd', /\blerd\b["']?\s+(?:php|node|npm|npx|composer)\b/i],
  ['sail', /\bsail\b/i],
  ['container', /\b(?:docker|podman)\b/i],
];

/** One of Herd's per-version names (`php84`), not `php-config84` or `phpize84`; `%~dp0php84` counts. */
const HERD_VERSION = /(?<![A-Za-z_-])php(\d{1,3})(?![\w-])/gi;

const isHerdShim = (file: string, body: string) =>
  /[\\/]herd[\\/]bin[\\/][^\\/]+$/i.test(file) || /\bherd\b/i.test(body);

/** The one binary of Herd's that the shim names and that exists, or null when it names none or several. */
function herdBinary(
  file: string,
  body: string,
  fs: ToolFileSystem,
  platform: NodeJS.Platform,
): string | null {
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const dir = flavour.dirname(file);
  const [only, ...others] = new Set(
    [...body.matchAll(HERD_VERSION)]
      .map(([, digits]) => `php${digits}`)
      .map((name) => (platform === 'win32' ? flavour.join(dir, name, 'php.exe') : flavour.join(dir, name)))
      .filter((binary) => fs.isFile(binary)),
  );
  return others.length === 0 ? (only ?? null) : null;
}

/** Classifies a candidate from its first 4 KB; a file that can't be read counts as a binary (running it will tell). */
export function classifyScript(file: string, fs: RuntimeFileSystem, platform: NodeJS.Platform): ScriptClass {
  const head = fs.head(file, SCRIPT_HEAD_BYTES);
  const batch = /\.(?:bat|cmd)$/i.test(file);
  if (head === null || (!batch && head.subarray(0, 2).toString('latin1') !== '#!')) return { kind: 'binary' };
  const body = head
    .toString('utf8')
    .split(/\r?\n/)
    .slice(batch ? 0 : 1)
    .filter((line) => !COMMENT.test(line))
    .join('\n');
  for (const [wrapper, pattern] of WRAPPERS) if (pattern.test(body)) return { kind: 'wrapper', wrapper };
  const binary = isHerdShim(file, body) ? herdBinary(file, body, fs, platform) : null;
  return binary === null ? { kind: 'script' } : { kind: 'shim', binary };
}

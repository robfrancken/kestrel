import path from 'node:path';

import type { RuntimeFileSystem } from '#core/runtimes/wrappers';

// A fake filesystem for runtime discovery: absolute file paths (POSIX or Windows) mapped to their contents.

/** A real binary's first bytes: Mach-O on macOS, ELF on Linux, PE on Windows. */
export const BINARY = {
  darwin: Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01]),
  linux: Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]),
  win32: Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'latin1'),
} as const;

export interface FakeFileSystem extends RuntimeFileSystem {
  /** Each head() call: the file and the bytes asked for. */
  reads: Array<{ file: string; bytes: number }>;
}

/** `files` maps each path to its contents (a string is a script's text); a missing one is a binary of `platform`. */
export function fakeFs(
  platform: 'darwin' | 'linux' | 'win32',
  files: Record<string, string | Buffer | null> | string[],
): FakeFileSystem {
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const entries = Array.isArray(files) ? Object.fromEntries(files.map((file) => [file, null])) : files;
  const reads: FakeFileSystem['reads'] = [];
  return {
    reads,
    isFile: (file) => file in entries,
    list: (dir) => {
      const prefix = dir.endsWith(flavour.sep) ? dir : dir + flavour.sep;
      const names = Object.keys(entries)
        .filter((file) => file.startsWith(prefix))
        .map((file) => file.slice(prefix.length).split(flavour.sep)[0] ?? '');
      return [...new Set(names)].sort();
    },
    head: (file, bytes) => {
      reads.push({ file, bytes });
      if (!(file in entries)) return null;
      const content = entries[file] ?? BINARY[platform];
      return (typeof content === 'string' ? Buffer.from(content) : content).subarray(0, bytes);
    },
    // The fake has no links: a folder is any path with a file under it.
    isRealFolder: (dir) => {
      const prefix = dir.endsWith(flavour.sep) ? dir : dir + flavour.sep;
      return Object.keys(entries).some((file) => file.startsWith(prefix));
    },
  };
}

import { constants, type Stats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

export interface FileFacts {
  kind: 'file' | 'directory' | 'symlink' | 'other';
  /** Permission bits only (`& 0o7777`). Windows reports 0o666 for every file. */
  mode: number;
  /** Windows reports 0. */
  uid: number;
  size: number;
}

/** The two file reads `suite-mcp` makes, behind an interface so tests can play any platform. */
export interface LocalFiles {
  /** `lstat`: never follows a symlink. */
  facts(path: string): Promise<FileFacts>;
  /**
   * Opens `path` without following a symlink (ELOOP) and reads it, the facts and the bytes from one handle so the file
   * can't be swapped in between. `bytes` is null when it isn't a regular file or is larger than `maxBytes`.
   */
  read(path: string, maxBytes: number): Promise<{ facts: FileFacts; bytes: Uint8Array | null }>;
}

function factsOf(stats: Stats): FileFacts {
  const kind = stats.isFile()
    ? 'file'
    : stats.isDirectory()
      ? 'directory'
      : stats.isSymbolicLink()
        ? 'symlink'
        : 'other';
  return { kind, mode: stats.mode & 0o7777, uid: stats.uid, size: stats.size };
}

// O_NONBLOCK: a FIFO put in the file's place can't hang the open. Windows has neither flag.
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export const nodeFiles: LocalFiles = {
  facts: async (path) => factsOf(await lstat(path)),
  async read(path, maxBytes) {
    const handle = await open(path, READ_FLAGS);
    try {
      const facts = factsOf(await handle.stat());
      if (facts.kind !== 'file' || facts.size > maxBytes) return { facts, bytes: null };
      const buffer = Buffer.alloc(facts.size);
      const { bytesRead } = await handle.read(buffer, 0, facts.size, 0);
      return { facts, bytes: new Uint8Array(buffer.subarray(0, bytesRead)) };
    } finally {
      await handle.close();
    }
  },
};

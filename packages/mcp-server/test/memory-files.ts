import type { FileFacts, LocalFiles } from '../src/files';

export interface MemoryEntry {
  kind: FileFacts['kind'];
  mode: number;
  uid: number;
  text?: string;
}

function fsError(code: string, path: string): Error {
  return Object.assign(new Error(`${code}: ${path}`), { code });
}

/**
 * A file system in memory, so a test can give each file the mode and owner a platform would report: Windows reports
 * 0o666 and uid 0 for everything.
 */
export function memoryFiles(
  entries: Record<string, MemoryEntry>,
): LocalFiles & { entries: Map<string, MemoryEntry> } {
  const map = new Map(Object.entries(entries));
  const factsOf = (path: string): FileFacts => {
    const entry = map.get(path);
    if (!entry) throw fsError('ENOENT', path);
    return { kind: entry.kind, mode: entry.mode, uid: entry.uid, size: Buffer.byteLength(entry.text ?? '') };
  };
  return {
    entries: map,
    facts: (path) => Promise.resolve().then(() => factsOf(path)),
    read: (path, maxBytes) =>
      Promise.resolve().then(() => {
        const facts = factsOf(path);
        // O_NOFOLLOW: opening a symlink fails.
        if (facts.kind === 'symlink') throw fsError('ELOOP', path);
        const bytes =
          facts.kind === 'file' && facts.size <= maxBytes
            ? new TextEncoder().encode(map.get(path)?.text ?? '')
            : null;
        return { facts, bytes };
      }),
  };
}

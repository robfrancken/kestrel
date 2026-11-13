import type { QueryFile } from './backing';
import { textHash } from './text-hash';

// Database 1.x §6.3, the restore table: a file tab coming back from a restart, after its draft loads, against what
// `sqlFiles.read` finds on disk now (null: gone, or no longer a readable text file).

export type FileBanner = 'changedOnDisk' | 'deleted' | 'saveConflict' | 'readFailed' | 'saveFailed' | null;

export interface RestoredFile {
  text: string;
  modified: boolean;
  banner: FileBanner;
  toast: 'reloaded' | null;
  /** The payload's diskHash and baseline become the disk's version. */
  refresh: boolean;
}

export function restoreFile(input: {
  file: QueryFile;
  draft: string;
  disk: { text: string; hash: string } | null;
}): RestoredFile {
  const { file, draft, disk } = input;
  const kept = { text: draft, toast: null, refresh: false } as const;
  if (disk === null) return { ...kept, modified: true, banner: 'deleted' };
  // Also a crash between writing the file and saving the payload: the draft is the new disk text.
  if (disk.text === draft) return { ...kept, modified: false, banner: null, refresh: true };
  if (disk.hash === file.diskHash) return { ...kept, modified: true, banner: null };
  if (textHash(draft) === file.baseline)
    return { text: disk.text, modified: false, banner: null, toast: 'reloaded', refresh: true };
  return { ...kept, modified: true, banner: 'changedOnDisk' };
}

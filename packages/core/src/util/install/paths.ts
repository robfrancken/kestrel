// Paths inside an archive or an installed folder (sites Phase 3 plan §3.1.2; shared with WP 5.2): what an archive may
// be, and a relative path that can't leave the folder it is read against.

export const ARCHIVE_KINDS = ['tar.gz', 'tar.xz', 'zip'] as const;
export type ArchiveKind = (typeof ARCHIVE_KINDS)[number];

/** A relative path inside the folder: forward slashes, no `..`, nothing absolute. */
export function isInsidePath(relative: string): boolean {
  return (
    relative !== '' &&
    !relative.includes('\\') &&
    !relative.includes('\0') &&
    !relative.startsWith('/') &&
    !/^[A-Za-z]:/.test(relative) &&
    relative.split('/').every((segment) => segment !== '..')
  );
}

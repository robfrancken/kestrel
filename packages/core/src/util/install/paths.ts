// Paths inside an archive or an installed folder (sites Phase 3 plan §3.1.2; shared with WP 5.2): what an archive may
// be, and a relative path that can't leave the folder it is read against.

/** `binary`: the download is the executable itself (cloudflared's Linux and Windows builds), saved under its name. */
export const ARCHIVE_KINDS = ['tar.gz', 'tar.xz', 'zip', 'binary'] as const;
export type ArchiveKind = (typeof ARCHIVE_KINDS)[number];

/**
 * A relative path inside the folder: forward slashes, no `..`, nothing absolute, and no colon anywhere (a drive on
 * Windows, or an NTFS alternate stream: `a:b` writes into `a`; review of #491).
 */
export function isInsidePath(relative: string): boolean {
  return (
    relative !== '' &&
    !relative.includes('\\') &&
    !relative.includes('\0') &&
    !relative.startsWith('/') &&
    !relative.includes(':') &&
    relative.split('/').every((segment) => segment !== '..')
  );
}

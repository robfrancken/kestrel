// A hardened download and unpack (sites Phase 3 plan §3.1.3; shared with WP 5.2's driver installs since its PR 2):
// a download pinned to its hosts, size and SHA-256 under its caller's egress purpose, an unpack that refuses anything
// that could land outside its folder, and the rename that puts the result in place.
export { downloadVerified, type DownloadDeps, type DownloadSource } from './download';
export { ARCHIVE_PROBLEMS, InstallError, type ArchiveProblem } from './errors';
export { extractArchive, type ExtractDeps, type ExtractOptions } from './extract';
export { ARCHIVE_KINDS, isInsidePath, type ArchiveKind } from './paths';
export { renameRetrying } from './rename';

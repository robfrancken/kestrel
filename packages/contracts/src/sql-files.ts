import { z } from 'zod';

import { Sha256HexSchema } from './protection';

// Database 1.x §6.2 (WP 10.4): query tabs backed by .sql files. The core reads and writes them (sqlFiles.*); the
// renderer never touches the file system. Errors use existing codes: NOT_FOUND; IO_ERROR with data.code (EACCES,
// EROFS, ENOSPC, EBUSY…); INVALID_INPUT with data: SqlFileInvalidData.

export type SqlFileEncoding = 'utf8' | 'utf8bom' | 'utf16le' | 'utf16be';
export type SqlFileEol = 'lf' | 'crlf';

/** A file's version on disk. `hash` is the SHA-256 of its bytes (lowercase hex); `modifiedAt` is ISO 8601. */
export interface SqlFileVersion {
  hash: string;
  size: number;
  modifiedAt: string;
}

/** The editor's benchmarked size: sqlFiles.read refuses bigger files (`tooLarge`). */
export const SQL_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** Paths per sqlFiles.stat call. */
export const SQL_FILE_STAT_MAX = 100;
/** Paths sqlFiles.forget keeps: the file tabs of one window. */
export const SQL_FILE_FORGET_KEEP_MAX = 1000;

/**
 * `data.reason` of INVALID_INPUT: not a regular file, over SQL_FILE_MAX_BYTES, binary content, an encoding other than
 * UTF-8 or UTF-16, a path inside {brand}'s data, temp or logs folder (after resolving symlinks), or a file the user
 * didn't choose (`notChosen`: never picked in the open or save dialog or opened by the OS, not opened for 90 days, or
 * forgotten by sqlFiles.forget). The transfer and import/export methods that take a path (transfer.*, results.saveCell,
 * connections.exportFile, .importFile, .external.read, themes.import, egress.export, timeline.export, snippets.readFile
 * and .writeFile) refuse one with `notChosen` too: not picked in a dialog with `grant` of the kind the method needs
 * (open to read, save to write, directory for an export of several tables), or picked over an hour ago.
 * connections.importFile and .external.read need `grant: 'import'`, and transfer.restore to a SQLite connection needs
 * `'database'` (ROB-121).
 *
 * ROB-121: saved paths are refused with `notChosen` where the core uses them, when no dialog granted them for that use:
 * a connection's SQLite file (`database`), TLS files and SSH keys (`key`) when connections.open or .test connect and
 * when transfer.backup or .restore use the file; a server's SSH keys (`key`) when it connects; a folder (`project`) in
 * projects.detect, .create, .update (rootPath), code.detect ({ path }), code.run and code.apply (a local folder target).
 */
export const SQL_FILE_INVALID_REASONS = [
  'notAFile',
  'tooLarge',
  'binary',
  'encoding',
  'appData',
  'notChosen',
] as const;
export type SqlFileInvalidReason = (typeof SQL_FILE_INVALID_REASONS)[number];

/** `data` of INVALID_INPUT from sqlFiles.read and sqlFiles.write. */
export interface SqlFileInvalidData {
  reason: SqlFileInvalidReason;
}

/** `path` comes back absolute (path.resolve: a symlink's own path, not its target); `text` uses `\n`. */
export type SqlFileRead = {
  path: string;
  text: string;
  encoding: SqlFileEncoding;
  eol: SqlFileEol;
} & SqlFileVersion;

/**
 * What sqlFiles.write may replace: only that version (Save), only nothing ('new': a path typed in a prompt), or
 * whatever is there ('any': after the OS save dialog asked, or after the user chose Overwrite).
 */
export type SqlFileExpect = { hash: string } | 'new' | 'any';

/** `changed`: the file isn't the expected version (`current` null: it's gone). `exists`: 'new' found a file. */
export type SqlFileWriteResult =
  | ({ status: 'written' } & SqlFileVersion)
  | { status: 'changed'; current: SqlFileVersion | null }
  | { status: 'exists'; current: SqlFileVersion };

export type SqlFileStat = ({ path: string; exists: true } & SqlFileVersion) | { path: string; exists: false };

export const SqlFileEncodingSchema = z.enum(['utf8', 'utf8bom', 'utf16le', 'utf16be']);
export const SqlFileEolSchema = z.enum(['lf', 'crlf']);

const version = {
  hash: Sha256HexSchema,
  size: z.number().int().nonnegative(),
  modifiedAt: z.string(),
};

export const SqlFileVersionSchema = z.object(version);

export const SqlFileInvalidDataSchema = z.object({ reason: z.enum(SQL_FILE_INVALID_REASONS) });

export const SqlFileReadSchema = z.object({
  path: z.string(),
  text: z.string(),
  encoding: SqlFileEncodingSchema,
  eol: SqlFileEolSchema,
  ...version,
});

export const SqlFileExpectSchema = z.union([
  z.object({ hash: Sha256HexSchema }),
  z.literal('new'),
  z.literal('any'),
]);

export const SqlFileWriteResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('written'), ...version }),
  z.object({ status: z.literal('changed'), current: SqlFileVersionSchema.nullable() }),
  z.object({ status: z.literal('exists'), current: SqlFileVersionSchema }),
]);

export const SqlFileStatSchema = z.discriminatedUnion('exists', [
  z.object({ path: z.string(), exists: z.literal(true), ...version }),
  z.object({ path: z.string(), exists: z.literal(false) }),
]);

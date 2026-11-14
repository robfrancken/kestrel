import { lstat } from 'node:fs/promises';
import path from 'node:path';

import type { RecipeSourceKind, SitesProjectSection } from '@suite/contracts';
import { parse } from 'yaml';

import { readTextNoFollow } from '#core/files/read';

// Local sites design §10.2 and plan §3.1.3 (WP 13.8): how recipe import reads a tool's file. The folder is the
// repository's and the home folder's files are other tools', so a file is read, never run: without following a link,
// at most 1 MB, and YAML with an alias cap and unique keys. A file that is too big, a link, or malformed is a skipped
// source, never an error, and nothing read is logged.

/** What one file gave: the section's keys it would fill, and what it couldn't map (`<what>: <reason code>`). */
export interface Imported {
  kind: RecipeSourceKind;
  /** Relative to the site folder. */
  file: string;
  section: SitesProjectSection;
  skipped: string[];
}

/**
 * Why an importer skips something (#272): the `<reason code>` of a skipped entry. The Recipe tab says each in words,
 * from the app's locale (`sites.recipe.skipReason`), so a code added here needs its sentence there.
 */
export const SKIP_REASONS = [
  'needsShell',
  'downloads',
  'appLog',
  'composerOnly',
  'runStep',
  'unknown',
  'herdService',
  'ddevDatabase',
  'unreadable',
  'invalid',
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

/** A skipped entry: `<what>: <reason code>`. */
export const skippedEntry = (what: string, reason: SkipReason): string => `${what}: ${reason}`;

/** Files bigger than this are not a tool's settings. */
export const MAX_SOURCE_BYTES = 1024 * 1024;

export type SourceRead<T> =
  { state: 'missing' } | { state: 'skipped'; reason: 'unreadable' | 'invalid' } | { state: 'ok'; value: T };

/** A file's text: missing, unreadable (a link, not a regular file, over 1 MB), or read. */
export async function readSource(file: string): Promise<SourceRead<string>> {
  try {
    // Windows has no O_NOFOLLOW: a link is refused here, as readTextNoFollow refuses one on POSIX.
    if ((await lstat(file)).isSymbolicLink()) return { state: 'skipped', reason: 'unreadable' };
  } catch {
    return { state: 'missing' };
  }
  const text = await readTextNoFollow(file, MAX_SOURCE_BYTES);
  return text === null ? { state: 'skipped', reason: 'unreadable' } : { state: 'ok', value: text };
}

export type Mapping = Record<string, unknown>;

export const isMapping = (value: unknown): value is Mapping =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A file whose top level is a mapping, parsed by `parseText` (which throws on malformed text). */
async function readMapping(file: string, parseText: (text: string) => unknown): Promise<SourceRead<Mapping>> {
  const read = await readSource(file);
  if (read.state !== 'ok') return read;
  try {
    const value = parseText(read.value);
    return isMapping(value) ? { state: 'ok', value } : { state: 'skipped', reason: 'invalid' };
  } catch {
    return { state: 'skipped', reason: 'invalid' };
  }
}

/**
 * A YAML file's top-level mapping. `maxAliasCount` stops an alias bomb, a repeated key is an error rather than a
 * silent overwrite, and `logLevel: 'error'` keeps warnings (which quote the file) out of the process's warnings.
 */
export const readYaml = (file: string): Promise<SourceRead<Mapping>> =>
  readMapping(file, (text) => parse(text, { maxAliasCount: 100, uniqueKeys: true, logLevel: 'error' }));

export const readJson = (file: string): Promise<SourceRead<Mapping>> =>
  readMapping(file, (text) => JSON.parse(text));

/** What `map` makes of `file` in `root`: null when it's missing or gives nothing, a skipped source when unusable. */
export async function importFile<T>(
  kind: RecipeSourceKind,
  root: string,
  file: string,
  read: (file: string) => Promise<SourceRead<T>>,
  map: (value: T) => Pick<Imported, 'section' | 'skipped'> | null,
): Promise<Imported | null> {
  const found = await read(path.join(root, file));
  if (found.state === 'missing') return null;
  if (found.state === 'skipped')
    return { kind, file, section: {}, skipped: [skippedEntry(file, found.reason)] };
  const mapped = map(found.value);
  if (mapped === null || (Object.keys(mapped.section).length === 0 && mapped.skipped.length === 0))
    return null;
  return { kind, file, ...mapped };
}

/** A version as written (YAML reads an unquoted `22` or `8.3` as a number), or null. */
export function versionText(value: unknown): string | null {
  const version = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  return version === '' ? null : version;
}

/** A tool's PHP version as a constraint: `8.3` becomes `8.3.*`, so any 8.3 release serves; anything else as written. */
export function phpConstraint(value: unknown): string | null {
  const version = versionText(value);
  return version !== null && /^\d+\.\d+$/.test(version) ? `${version}.*` : version;
}

import type { Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

import type { SuiteErrorException } from '@suite/contracts';
import yauzl from 'yauzl';

import { parseJsonc } from './jsonc';
import { isRecord, themeInvalid, unreadable } from './util';
import { mergeVsCodeThemes, type VsCodeTheme } from './vscode';

// Theming design §5: a .vsix is a zip. Only extension/package.json and the theme files it lists under
// contributes.themes (with their `include`s inside the archive) are inflated, into memory: nothing is written or run.
// Every limit is checked while reading: the archive's size before opening it, the entry count and every entry name in
// the central directory before inflating anything, each entry's declared size before inflating it and its actual size
// while it inflates.

export const VSIX_LIMITS = {
  archiveBytes: 20 * 1024 * 1024,
  entries: 2000,
  entryBytes: 1024 * 1024,
  includeDepth: 5,
} as const;

export interface VsixTheme {
  label: string;
  uiTheme: string;
  /** The entry's name in the archive, inside extension/. */
  path: string;
}

const ROOT = 'extension/';
/** The two files every .vsix has outside extension/; they are never read. */
const ROOT_FILES = new Set(['extension.vsixmanifest', '[Content_Types].xml']);
const NESTED_ARCHIVE = /\.(?:zip|vsix|jar)$/i;
const TYPE_OF_UI_THEME: Readonly<Record<string, VsCodeTheme['type']>> = {
  vs: 'light',
  'vs-dark': 'dark',
  'hc-black': 'hc',
  'hc-light': 'hcLight',
};

/** yauzl's own checks of entry names, which it reports as errors while reading the central directory. */
const UNSAFE_NAME = /^(?:invalid characters in fileName|absolute path|invalid relative path)/;

interface Archive {
  zip: yauzl.ZipFile;
  entries: Map<string, yauzl.Entry>;
}

/** A safe entry name inside the archive, or null: normalised, relative, and within extension/. */
function insideExtension(name: string): string | null {
  const normal = path.posix.normalize(name);
  return normal.startsWith(ROOT) && !normal.split('/').includes('..') ? normal : null;
}

/** Why an entry name is refused, given the names seen before it; null when it is fine. */
function nameProblem(name: string, seen: ReadonlyMap<string, unknown>): SuiteErrorException | null {
  if (!ROOT_FILES.has(name) && insideExtension(name) !== name) {
    return themeInvalid('unsafeEntry', 'The archive has an entry outside extension/');
  }
  if (seen.has(name)) return themeInvalid('unsafeEntry', 'The archive has two entries with one name');
  if (NESTED_ARCHIVE.test(name)) return themeInvalid('nestedArchive', 'The archive holds another archive');
  return null;
}

/** Opens the archive and reads its central directory, checking the size, the count and every name. */
async function open(file: string): Promise<Archive> {
  let info: Stats;
  try {
    info = await stat(file);
  } catch (error) {
    throw unreadable(error);
  }
  // A FIFO or device would block or never end: only a regular file can be an archive.
  if (!info.isFile()) throw themeInvalid('notATheme', 'The file is not a zip archive');
  if (info.size > VSIX_LIMITS.archiveBytes)
    throw themeInvalid('tooLarge', 'The archive is larger than 20 MB');
  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.openPromise(file, {
      lazyEntries: true,
      autoClose: false,
      validateEntrySizes: true,
      strictFileNames: true,
    });
  } catch {
    throw themeInvalid('notATheme', 'The file is not a zip archive');
  }
  try {
    if (zip.entryCount > VSIX_LIMITS.entries) {
      throw themeInvalid('tooManyEntries', `The archive has more than ${VSIX_LIMITS.entries} entries`);
    }
    const entries = await new Promise<Map<string, yauzl.Entry>>((resolve, reject) => {
      const found = new Map<string, yauzl.Entry>();
      zip.on('entry', (entry: yauzl.Entry) => {
        const problem = nameProblem(entry.fileName, found);
        if (problem !== null) return reject(problem);
        found.set(entry.fileName, entry);
        zip.readEntry();
      });
      zip.on('end', () => resolve(found));
      zip.on('error', (error: Error) =>
        reject(
          UNSAFE_NAME.test(error.message)
            ? themeInvalid('unsafeEntry', 'The archive has an unsafe entry name')
            : themeInvalid('notATheme', 'The zip archive is damaged'),
        ),
      );
      zip.readEntry();
    });
    return { zip, entries };
  } catch (error) {
    zip.close();
    throw error;
  }
}

async function withArchive<T>(file: string, read: (archive: Archive) => Promise<T>): Promise<T> {
  const archive = await open(file);
  try {
    return await read(archive);
  } finally {
    archive.zip.close();
  }
}

/** Inflates one entry into memory, refusing it past VSIX_LIMITS.entryBytes by its declared or its actual size. */
async function readEntry({ zip, entries }: Archive, name: string): Promise<string | null> {
  const entry = entries.get(name);
  if (entry === undefined) return null;
  if (entry.uncompressedSize > VSIX_LIMITS.entryBytes)
    throw themeInvalid('tooLarge', `${name} is larger than 1 MB`);
  let stream: Readable;
  try {
    stream = await zip.openReadStreamPromise(entry);
  } catch {
    throw themeInvalid('notATheme', `${name} could not be read`);
  }
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    stream.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > VSIX_LIMITS.entryBytes) {
        stream.destroy();
        reject(themeInvalid('tooLarge', `${name} is larger than 1 MB`));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('error', (error: Error) =>
      reject(
        /^too many bytes/.test(error.message)
          ? themeInvalid('tooLarge', `${name} is larger than it says`)
          : themeInvalid('notATheme', `${name} could not be read`),
      ),
    );
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

async function readJson(archive: Archive, name: string): Promise<unknown> {
  const text = await readEntry(archive, name);
  if (text === null) throw themeInvalid('notATheme', `The archive has no ${name}`);
  const read = parseJsonc(text);
  if (!read.ok) throw themeInvalid('syntax', `${name}: ${read.message}`, read.line);
  return read.value;
}

/** `relative` resolved from the folder of `from`; unsafeEntry when it leaves extension/. */
function resolveInside(from: string, relative: string): string {
  const joined = relative.startsWith('/') ? relative : path.posix.join(path.posix.dirname(from), relative);
  const name = insideExtension(joined);
  if (name === null) throw themeInvalid('unsafeEntry', 'The archive refers to a file outside extension/');
  return name;
}

async function themesOf(archive: Archive): Promise<VsixTheme[]> {
  const manifest = await readJson(archive, `${ROOT}package.json`);
  const contributes = isRecord(manifest) ? manifest['contributes'] : undefined;
  const listed = isRecord(contributes) ? contributes['themes'] : undefined;
  const themes = (Array.isArray(listed) ? listed : []).filter(isRecord).flatMap((theme): VsixTheme[] => {
    const themePath = theme['path'];
    if (typeof themePath !== 'string') return [];
    const name = resolveInside(`${ROOT}package.json`, themePath);
    const label = typeof theme['label'] === 'string' ? theme['label'] : path.posix.basename(name, '.json');
    const uiTheme = typeof theme['uiTheme'] === 'string' ? theme['uiTheme'] : '';
    return [{ label, uiTheme, path: name }];
  });
  if (themes.length === 0) throw themeInvalid('noThemes', 'The extension contributes no colour themes');
  return themes;
}

/** Lists contributes.themes from extension/package.json. THEME_INVALID { reason } on any limit or unsafe entry. */
export function listVsixThemes(file: string): Promise<VsixTheme[]> {
  return withArchive(file, themesOf);
}

/** Reads one listed theme, following `include` only to files inside extension/ in the same archive (cycle-safe). */
export function readVsixTheme(file: string, theme: VsixTheme): Promise<VsCodeTheme> {
  return withArchive(file, async (archive) => {
    const listed = (await themesOf(archive)).some((known) => known.path === theme.path);
    if (!listed) throw themeInvalid('notATheme', 'The theme is not listed in the extension');
    const seen = new Set<string>();
    const load = async (name: string, depth: number): Promise<VsCodeTheme> => {
      seen.add(name);
      const value = await readJson(archive, name);
      if (!isRecord(value)) throw themeInvalid('notATheme', `${name} is not a colour theme`);
      const own = value as VsCodeTheme;
      const include = own.include;
      if (typeof include !== 'string' || depth >= VSIX_LIMITS.includeDepth) return own;
      const next = resolveInside(name, include);
      if (seen.has(next) || !archive.entries.has(next)) return own;
      return mergeVsCodeThemes(await load(next, depth + 1), own);
    };
    const read = await load(theme.path, 0);
    const merged: VsCodeTheme = { ...read };
    delete merged.include;
    if (merged.type === undefined && Object.hasOwn(TYPE_OF_UI_THEME, theme.uiTheme)) {
      merged.type = TYPE_OF_UI_THEME[theme.uiTheme];
    }
    return merged;
  });
}

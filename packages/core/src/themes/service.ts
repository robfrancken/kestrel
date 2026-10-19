import { mkdir, stat, unlink } from 'node:fs/promises';

import {
  BUILTIN_THEME_IDS,
  suiteError,
  THEME_FILE_MAX_BYTES,
  type ResolvedTheme,
  type ThemeFile,
  type ThemeId,
  type ThemeProblem,
  type ThemeSummary,
} from '@suite/contracts';
import { baseFor, BUILTIN_THEMES, builtinTheme, validateTheme } from '@suite/ui-kit/themes';

import { writeAtomically } from '../util/atomic-write';
import type { CorePaths, CoreServices, EventBus, Logger } from '../services';
import { parseThemeFile, serializeThemeFile } from './files';
import { customId, fileStemOf, listThemeFiles, slugifyThemeName, themeFilePath, themesDir } from './paths';
import { errnoCode, readRegularFile } from './util';

// Theming design §5 and §10: custom themes are the {brand} theme files in <dataFolder>/themes/, judged by the same
// validator as the renderer's. The folder is read once, then kept current by `refresh` (the watcher) and by `save`
// and `remove`. A file that stops parsing keeps its last good version with a `syntax` problem; one that never parsed
// isn't listed. Theme names may be logged; file contents never are.

export type ThemeChange = 'added' | 'changed' | 'removed';

export interface ThemesService {
  /** Built-ins (BUILTIN_THEME_IDS order), then custom themes by name. */
  list(): Promise<ThemeSummary[]>;
  /** NOT_FOUND for unknown ids. */
  get(id: ThemeId): Promise<{ theme: ResolvedTheme; problems: ThemeProblem[] }>;
  /** Writes `<slug of fileName>.json`: THEME_EXISTS when it exists and `overwrite` is false; INVALID_INPUT over 256 kB. */
  save(file: ThemeFile, fileName: string, overwrite: boolean): Promise<ThemeSummary>;
  /** NOT_FOUND when there is no such file. */
  remove(id: `custom:${string}`): Promise<void>;
  /** Creates the folder if missing, and returns its path. */
  reveal(): Promise<{ path: string }>;
  /** Re-reads one file (the watcher calls this); returns what changed, for themes.changed, or null for nothing. */
  refresh(stem: string): Promise<ThemeChange | null>;
  close(): void;
}

interface Entry {
  /** The text last read, so a file written again with the same content (our own save) isn't a change. */
  text: string;
  /** The last version that parsed; null for a file that never did (not listed). */
  good: ThemeFile | null;
  /** The line of the current text's syntax error, while it doesn't parse. */
  syntax: { line: number | null } | null;
}

const syntaxProblem = (line: number | null): ThemeProblem => ({
  code: 'syntax',
  key: '',
  against: null,
  ratio: null,
  required: null,
  line,
  replaced: false,
});

const BUILTIN_SUMMARIES: readonly ThemeSummary[] = BUILTIN_THEME_IDS.map((id) => ({
  id,
  name: BUILTIN_THEMES[id].name,
  kind: BUILTIN_THEMES[id].kind,
  source: 'builtin',
  problems: 0,
}));

export function createThemesService(deps: {
  paths: CorePaths;
  logger: Logger;
  events: EventBus;
}): ThemesService {
  const { logger, events } = deps;
  const dir = themesDir(deps.paths);
  const entries = new Map<string, Entry>();
  let loaded: Promise<void> | null = null;

  const resolve = (stem: string, entry: Entry & { good: ThemeFile }) => {
    const { theme, problems } = validateTheme({ ...entry.good, id: customId(stem) }, baseFor(entry.good));
    return { theme, problems: entry.syntax ? [syntaxProblem(entry.syntax.line), ...problems] : problems };
  };

  const summary = (stem: string, entry: Entry & { good: ThemeFile }): ThemeSummary => {
    const { theme, problems } = resolve(stem, entry);
    return { id: theme.id, name: theme.name, kind: theme.kind, source: 'custom', problems: problems.length };
  };

  const listed = (entry: Entry | undefined): entry is Entry & { good: ThemeFile } =>
    entry !== undefined && entry.good !== null;

  /** The file's text, or null when it is missing, outside the folder or too big (logged, never read). */
  const readText = async (stem: string): Promise<string | null> => {
    const file = await themeFilePath(dir, stem);
    if (file === null) return null;
    try {
      const read = await readRegularFile(file, THEME_FILE_MAX_BYTES);
      if (read.ok) return read.text;
      logger.warn(
        read.reason === 'tooLarge'
          ? 'Skipped a theme file over the size limit'
          : 'Skipped a theme file that is not a regular file',
        { theme: stem },
      );
      return null;
    } catch (error) {
      if (errnoCode(error) !== 'ENOENT')
        logger.warn('A theme file could not be read', { theme: stem, code: errnoCode(error) });
      return null;
    }
  };

  /** Brings one entry up to date with its file; what a window that knew the old state would see change. */
  const sync = async (stem: string): Promise<ThemeChange | null> => {
    const before = entries.get(stem);
    const text = await readText(stem);
    if (text === null) {
      entries.delete(stem);
      return listed(before) ? 'removed' : null;
    }
    if (before !== undefined && before.text === text) return null;
    const read = parseThemeFile(text);
    if (read.ok) {
      entries.set(stem, { text, good: read.file, syntax: null });
      return listed(before) ? 'changed' : 'added';
    }
    logger.warn('A theme file is not valid', { theme: stem, line: read.line });
    entries.set(stem, { text, good: before?.good ?? null, syntax: { line: read.line } });
    return listed(before) ? 'changed' : null;
  };

  /** Reads the folder once; a folder that can't be read is tried again next time, and one bad file spoils nothing. */
  const load = (): Promise<void> =>
    (loaded ??= (async () => {
      let files: { stem: string }[];
      try {
        files = await listThemeFiles(dir);
      } catch (error) {
        loaded = null;
        logger.warn('The themes folder could not be read', { code: errnoCode(error) });
        return;
      }
      for (const { stem } of files) {
        try {
          await sync(stem);
        } catch {
          logger.warn('A theme file could not be read', { theme: stem });
        }
      }
    })());

  const notFound = (id: string) => suiteError('NOT_FOUND', `No theme ${id}`);

  return {
    async list() {
      await load();
      const custom = [...entries]
        .filter((pair): pair is [string, Entry & { good: ThemeFile }] => listed(pair[1]))
        .map(([stem, entry]) => summary(stem, entry))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return [...BUILTIN_SUMMARIES, ...custom];
    },

    async get(id) {
      const builtin = builtinTheme(id);
      if (builtin !== null) return { theme: builtin, problems: [] };
      await load();
      const stem = fileStemOf(id);
      const entry = stem === null ? undefined : entries.get(stem);
      if (stem === null || !listed(entry)) throw notFound(id);
      return resolve(stem, entry);
    },

    async save(file, fileName, overwrite) {
      await load();
      const stem = slugifyThemeName(fileName);
      const text = serializeThemeFile(file);
      if (Buffer.byteLength(text) > THEME_FILE_MAX_BYTES) {
        throw suiteError('INVALID_INPUT', `A theme file can be at most ${THEME_FILE_MAX_BYTES / 1024} kB`);
      }
      await mkdir(dir, { recursive: true });
      const target = await themeFilePath(dir, stem);
      if (target === null) throw suiteError('INVALID_INPUT', `${stem} can't be used as a theme file name`);
      const exists = await stat(target).then(
        () => true,
        () => false,
      );
      if (exists && !overwrite) {
        throw suiteError('THEME_EXISTS', `${stem}.json already exists`, { data: { id: customId(stem) } });
      }
      await writeAtomically(target, text, { what: 'The theme file' });
      const read = parseThemeFile(text);
      if (!read.ok) throw suiteError('INTERNAL', 'A saved theme file does not read back');
      const wasListed = listed(entries.get(stem));
      const entry = { text, good: read.file, syntax: null };
      entries.set(stem, entry);
      events.broadcast('themes.changed', { id: customId(stem), reason: wasListed ? 'changed' : 'added' });
      return summary(stem, entry);
    },

    async remove(id) {
      await load();
      const stem = fileStemOf(id);
      const target = stem === null ? null : await themeFilePath(dir, stem);
      if (stem === null || target === null) throw notFound(id);
      try {
        await unlink(target);
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') throw notFound(id);
        throw suiteError('IO_ERROR', `The theme file could not be removed (${errnoCode(error) ?? 'error'})`);
      }
      entries.delete(stem);
      events.broadcast('themes.changed', { id, reason: 'removed' });
    },

    async reveal() {
      await mkdir(dir, { recursive: true });
      return { path: dir };
    },

    async refresh(stem) {
      if (fileStemOf(customId(stem)) === null) return null;
      if (loaded === null) {
        // Nothing was read yet, so no window knows an older state: reading the folder is all there is to do.
        await load();
        return null;
      }
      await loaded;
      return sync(stem);
    },

    close() {
      entries.clear();
      loaded = null;
    },
  };
}

const registry = new WeakMap<CoreServices, ThemesService>();

/** Makes the themes service reachable from handlers, like runtimeInternals. */
export function registerThemes(services: CoreServices, themes: ThemesService): void {
  registry.set(services, themes);
}

export function themesOf(services: CoreServices): ThemesService {
  const themes = registry.get(services);
  if (themes === undefined) throw suiteError('INTERNAL', 'The themes service is not registered');
  return themes;
}

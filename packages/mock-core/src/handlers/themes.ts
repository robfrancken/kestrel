import {
  BUILTIN_THEME_IDS,
  CUSTOM_THEME_PREFIX,
  suiteError,
  THEME_FILE_MAX_BYTES,
  type ThemeFile,
  type ThemeSummary,
} from '@suite/contracts';
import { baseFor, BUILTIN_THEMES, builtinTheme, validateTheme } from '@suite/ui-kit/themes';

import { BAD_IMPORT_FILE, FAKE_IMPORT_FILES } from '../fixtures/themes';
import { defineMockHandlers } from '../runtime/define';
import type { MockState } from '../runtime/state';

// themes.* (theming design §5): custom themes live in mock.customThemes by file stem, judged by the same validator as
// the core's. themes.import recognises the file names in fixtures/themes.ts; any other path is an IO_ERROR.

/** The core's file name rule (core/src/themes/paths.ts): lower case, a-z, 0-9 and single dashes, at most 64. */
function slug(name: string): string {
  const out = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 64)
    .replace(/^-+|-+$/g, '');
  return out === '' ? 'theme' : out;
}

const idOf = (stem: string): `custom:${string}` => `${CUSTOM_THEME_PREFIX}${stem}`;

const resolve = (stem: string, file: ThemeFile) => validateTheme({ ...file, id: idOf(stem) }, baseFor(file));

function summary(stem: string, file: ThemeFile): ThemeSummary {
  const { theme, problems } = resolve(stem, file);
  return { id: theme.id, name: theme.name, kind: theme.kind, source: 'custom', problems: problems.length };
}

function custom(mock: MockState, id: string): { stem: string; file: ThemeFile } {
  const stem = id.startsWith(CUSTOM_THEME_PREFIX) ? id.slice(CUSTOM_THEME_PREFIX.length) : '';
  const file = mock.customThemes.get(stem);
  if (file === undefined) throw suiteError('NOT_FOUND', `No theme ${id}`);
  return { stem, file };
}

const baseName = (path: string): string => path.split(/[\\/]/).pop() ?? path;

export default defineMockHandlers({
  'themes.list': (_params, { mock }) => [
    ...BUILTIN_THEME_IDS.map((id): ThemeSummary => ({
      id,
      name: BUILTIN_THEMES[id].name,
      kind: BUILTIN_THEMES[id].kind,
      source: 'builtin',
      problems: 0,
    })),
    ...[...mock.customThemes]
      .map(([stem, file]) => summary(stem, file))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
  ],

  'themes.get': ({ id }, { mock }) => {
    const builtin = builtinTheme(id);
    if (builtin !== null) return { theme: builtin, problems: [] };
    const { stem, file } = custom(mock, id);
    return resolve(stem, file);
  },

  'themes.import': ({ path, pick }) => {
    const name = baseName(path);
    if (name === BAD_IMPORT_FILE) {
      throw suiteError('THEME_INVALID', 'The archive has an entry outside extension/', {
        data: { reason: 'unsafeEntry' },
      });
    }
    const known = Object.hasOwn(FAKE_IMPORT_FILES, name) ? FAKE_IMPORT_FILES[name] : undefined;
    if (known === undefined) throw suiteError('IO_ERROR', 'The file could not be read (ENOENT)');
    const picked = pick ?? 0;
    const chosen = known.themes[picked];
    if (chosen === undefined) throw suiteError('INVALID_INPUT', `The extension has no theme ${picked}`);
    const file = structuredClone(chosen.file);
    const fileName = slug(file.name);
    const { theme, problems } = resolve(fileName, file);
    return {
      file,
      theme,
      problems,
      fileName,
      format: known.format,
      choices:
        known.format === 'vscode-vsix' ? known.themes.map((t, index) => ({ index, label: t.label })) : [],
      picked,
    };
  },

  'themes.save': ({ theme, fileName, overwrite }, { mock }) => {
    const stem = slug(fileName);
    if (new TextEncoder().encode(`${JSON.stringify(theme, null, 2)}\n`).length > THEME_FILE_MAX_BYTES) {
      throw suiteError('INVALID_INPUT', `A theme file can be at most ${THEME_FILE_MAX_BYTES / 1024} kB`);
    }
    const existed = mock.customThemes.has(stem);
    if (existed && !overwrite) {
      throw suiteError('THEME_EXISTS', `${stem}.json already exists`, { data: { id: idOf(stem) } });
    }
    mock.customThemes.set(stem, structuredClone(theme));
    mock.persist('themes');
    mock.events.broadcast('themes.changed', { id: idOf(stem), reason: existed ? 'changed' : 'added' });
    return summary(stem, theme);
  },

  'themes.remove': ({ id }, { mock }) => {
    const { stem } = custom(mock, id);
    mock.customThemes.delete(stem);
    mock.persist('themes');
    mock.events.broadcast('themes.changed', { id, reason: 'removed' });
  },

  'themes.reveal': () => ({ path: '/mock/themes' }),
});

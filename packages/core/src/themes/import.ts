import path from 'node:path';

import { suiteError, ThemeFileSchema, type ThemeFile, type ThemeImportResult } from '@suite/contracts';
import { baseFor, validateTheme } from '@suite/ui-kit/themes';

import { parseJsonc } from './jsonc';
import { customId, slugifyThemeName } from './paths';
import { convertVsCodeTheme, isNativeThemeFile, type VsCodeTheme } from './vscode';
import { isRecord, readRegularFile, themeInvalid, unreadable } from './util';
import { listVsixThemes, readVsixTheme } from './vsix';

// themes.import (theming design §5, §10): reads only the chosen file, converts it and judges it, and never writes.
// A .json is a VS Code theme or already a {brand} theme file (at most 1 MB); a .vsix is read by vsix.ts.

const JSON_MAX_BYTES = 1024 * 1024;

/** A VS Code colour theme has `colors` or `tokenColors`; other JSON (a package.json, settings) is not one. */
const looksLikeVsCode = (value: unknown): value is VsCodeTheme =>
  isRecord(value) && (isRecord(value['colors']) || Array.isArray(value['tokenColors']));

async function readJsonTheme(
  file: string,
): Promise<{ file: ThemeFile; format: ThemeImportResult['format'] }> {
  let contents: Awaited<ReturnType<typeof readRegularFile>>;
  try {
    contents = await readRegularFile(file, JSON_MAX_BYTES);
  } catch (error) {
    throw unreadable(error);
  }
  if (!contents.ok) {
    throw contents.reason === 'tooLarge'
      ? themeInvalid('tooLarge', 'The theme file is larger than 1 MB')
      : themeInvalid('notATheme', 'The file is not a regular file');
  }
  const read = parseJsonc(contents.text);
  if (!read.ok) throw themeInvalid('syntax', read.message, read.line);
  if (isNativeThemeFile(read.value)) {
    if (!ThemeFileSchema.safeParse(read.value).success)
      throw themeInvalid('notATheme', 'The theme file is not valid');
    return { file: read.value as ThemeFile, format: 'native' };
  }
  if (!looksLikeVsCode(read.value)) throw themeInvalid('notATheme', 'The file is not a colour theme');
  return {
    file: convertVsCodeTheme(read.value, path.basename(file, path.extname(file))),
    format: 'vscode-json',
  };
}

export async function importTheme(file: string, pick: number | undefined): Promise<ThemeImportResult> {
  const extension = path.extname(file).toLowerCase();
  let converted: ThemeFile;
  let format: ThemeImportResult['format'];
  let choices: ThemeImportResult['choices'] = [];
  let picked = 0;
  if (extension === '.vsix') {
    const themes = await listVsixThemes(file);
    choices = themes.map((theme, index) => ({ index, label: theme.label }));
    picked = pick ?? 0;
    const chosen = themes[picked];
    if (chosen === undefined) throw suiteError('INVALID_INPUT', `The extension has no theme ${picked}`);
    converted = convertVsCodeTheme(await readVsixTheme(file, chosen), chosen.label);
    format = 'vscode-vsix';
  } else if (extension === '.json') {
    ({ file: converted, format } = await readJsonTheme(file));
  } else {
    throw themeInvalid('unsupportedType', 'Only .json and .vsix files can be imported');
  }
  const fileName = slugifyThemeName(converted.name);
  const { theme, problems } = validateTheme({ ...converted, id: customId(fileName) }, baseFor(converted));
  return { file: converted, theme, problems, fileName, format, choices, picked };
}

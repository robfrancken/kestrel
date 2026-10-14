import { ThemeFileSchema, type ThemeFile } from '@suite/contracts';

import { jsonErrorOffset } from '../util/json-error';

// Theming design §5: the {brand} theme file format on disk. Messages never quote the file, so they can be logged.

export type ReadThemeResult =
  { ok: true; file: ThemeFile } | { ok: false; message: string; line: number | null };

/** The 1-based line of an offset into text. */
export function lineAt(text: string, offset: number): number {
  return text.slice(0, offset).split('\n').length;
}

/** Where JSON text goes wrong, or null when the scanner can't say (nesting too deep for it). */
function errorLine(text: string): number | null {
  try {
    const offset = jsonErrorOffset(text);
    return offset === null ? null : lineAt(text, offset);
  } catch {
    return null;
  }
}

export function parseThemeFile(raw: string): ReadThemeResult {
  const text = raw.replace(/^\uFEFF/, '');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, message: 'The theme file is not valid JSON', line: errorLine(text) };
  }
  const result = ThemeFileSchema.safeParse(value);
  // The parsed value, not zod's output, so the file's key order is kept.
  if (result.success) return { ok: true, file: value as ThemeFile };
  const issue = result.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? 'the file' : issue.path.join('.');
  return { ok: false, message: `${where}: ${issue?.message ?? 'invalid'}`, line: null };
}

export function serializeThemeFile(file: ThemeFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

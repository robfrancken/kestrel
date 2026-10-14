import { parse, printParseErrorCode, type ParseError } from 'jsonc-parser';

import { lineAt } from './files';

// Theming design §5: VS Code theme files are JSONC: comments and trailing commas are allowed. Messages name the
// error, never the text, so they can be shown and logged.

export function parseJsonc(
  raw: string,
): { ok: true; value: unknown } | { ok: false; message: string; line: number } {
  const text = raw.replace(/^\uFEFF/, '');
  const errors: ParseError[] = [];
  let value: unknown;
  try {
    value = parse(text, errors, { allowTrailingComma: true, allowEmptyContent: false });
  } catch {
    // The parser recurses: nesting deep enough to exhaust the stack is not a theme.
    return { ok: false, message: 'Not valid JSON (nested too deeply)', line: 1 };
  }
  const [first] = errors;
  if (first === undefined) return { ok: true, value };
  return {
    ok: false,
    message: `Not valid JSON (${printParseErrorCode(first.error)})`,
    line: lineAt(text, first.offset),
  };
}

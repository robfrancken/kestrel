import type { CodeBinding, CodeInlineReason, CodeInlineResult } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';
import { splitStatements, tokenize, type Token } from '@suite/sql-tools';

import { findPlaceholders } from './placeholders';

// Query-lens design §4.3: a captured query's values filled in as the connection's own literals, for Explain. It never
// runs SQL: the open connection's dialect knows the session's escaping (MySQL NO_BACKSLASH_ESCAPES, Postgres
// standard_conforming_strings). The result is read again and must be one statement with exactly one literal at each
// placeholder and every other token unchanged; otherwise the original SQL comes back with `verifyFailed`. Nothing here
// logs SQL or values.
//
// sql-tools reads backslashes one fixed way, but a MySQL or Postgres session reads them by its settings, which can also
// change after the dialect read them. A backslash in the captured SQL could then move where the session thinks a
// string ends, and with it where a value lands, so such SQL isn't inlined. SQLite never treats a backslash as an escape.
const backslashUnsafe = (sql: string, dialect: InlineInput['dialect']): boolean =>
  dialect.sqlToolsDialect !== 'sqlite' && sql.includes('\\');

export interface InlineInput {
  sql: string;
  bindings: readonly CodeBinding[];
  dialect: Pick<Dialect, 'sqlToolsDialect' | 'literal'>;
  /** An offset in `sql`, mapped into the returned SQL. */
  position?: number;
}

interface Edit {
  /** What it replaces in the input. */
  start: number;
  end: number;
  text: string;
  /** A value's literal, or Postgres `??` becoming `?`. */
  literal: boolean;
  /** Where `text` starts in the result. */
  at: number;
}

const LITERAL_WORDS = new Set(['NULL', 'TRUE', 'FALSE']);

function literalFor(dialect: InlineInput['dialect'], value: CodeBinding): string | null {
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  try {
    return dialect.literal(value);
  } catch {
    return null;
  }
}

/** Where `position` lands once the edits are made: shifted past each one before it, at a literal's start inside one. */
function mapPosition(position: number, edits: readonly Edit[]): number {
  let shift = 0;
  for (const edit of edits) {
    if (position < edit.start) break;
    if (position < edit.end) return edit.at;
    shift = edit.at + edit.text.length - edit.end;
  }
  return position + shift;
}

/** How many tokens from `read[from]` make up exactly one literal spanning [start, end): 0 when they don't. */
function literalTokens(read: readonly Token[], from: number, start: number, end: number): number {
  const first = read[from];
  if (first?.start !== start) return 0;
  if (
    first.end === end &&
    (first.type === 'string' ||
      first.type === 'number' ||
      (first.type === 'keyword' && LITERAL_WORDS.has(first.text.toUpperCase())))
  )
    return 1;
  const second = read[from + 1];
  const signed =
    first.type === 'operator' &&
    (first.text === '-' || first.text === '+') &&
    second?.type === 'number' &&
    second.start === first.end &&
    second.end === end;
  return signed ? 2 : 0;
}

/**
 * Whether the dialect writes a backslash in a string as itself (MySQL with NO_BACKSLASH_ESCAPES, SQLite). sql-tools
 * reads MySQL strings with backslash escapes, so such literals are checked with their backslashes read as ordinary
 * characters, as the session reads them, and with escapes too, in case the session's sql_mode has changed since.
 */
function plainBackslashes(dialect: InlineInput['dialect']): boolean {
  try {
    return !dialect.literal('\\').includes('\\\\');
  } catch {
    return false;
  }
}

/** The result as the session reads it: backslashes inside the inserted literals become an ordinary character. */
function sessionReading(result: string, edits: readonly Edit[]): string {
  let out = '';
  let from = 0;
  for (const edit of edits) {
    if (!edit.literal) continue;
    out += result.slice(from, edit.at) + edit.text.replaceAll('\\', '_');
    from = edit.at + edit.text.length;
  }
  return out + result.slice(from);
}

/** Whether `reading` is one statement with the original's tokens, and one literal (or `?`) in each edit's place. */
function sameShape(
  reading: string,
  tokens: readonly Token[],
  edits: readonly Edit[],
  dialect: InlineInput['dialect']['sqlToolsDialect'],
): boolean {
  if (splitStatements(reading, dialect).length !== 1) return false;
  const read = tokenize(reading, dialect);
  let r = 0;
  let e = 0;
  let shift = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as Token;
    const edit = edits[e];
    if (edit?.start === token.start) {
      const end = edit.at + edit.text.length;
      if (edit.literal) {
        const count = literalTokens(read, r, edit.at, end);
        if (count === 0) return false;
        r += count;
      } else {
        const operator = read[r];
        if (operator?.start !== edit.at || operator.end !== end || operator.text !== '?') return false;
        r++;
      }
      while ((tokens[i + 1]?.start ?? Infinity) < edit.end) i++;
      shift = end - edit.end;
      e++;
      continue;
    }
    const same = read[r];
    if (same?.type !== token.type || same.text !== token.text || same.start !== token.start + shift)
      return false;
    r++;
  }
  return r === read.length;
}

function verified(
  result: string,
  tokens: readonly Token[],
  edits: readonly Edit[],
  input: InlineInput,
): boolean {
  const neutral =
    edits.some((edit) => edit.literal && edit.text.includes('\\')) && plainBackslashes(input.dialect);
  // The session's sql_mode can differ from the dialect's, so a literal with a backslash must read as the same one
  // literal with backslash escapes too.
  const readings = neutral ? [sessionReading(result, edits), result] : [result];
  return readings.every((reading) => sameShape(reading, tokens, edits, input.dialect.sqlToolsDialect));
}

export function inlineBindings(input: InlineInput): CodeInlineResult {
  const { sql, bindings, dialect, position } = input;
  const mapped = position === undefined ? {} : { position };
  const notInlined = (reason: CodeInlineReason): CodeInlineResult => ({
    sql,
    inlined: false,
    reason,
    ...mapped,
  });

  if (backslashUnsafe(sql, dialect)) return notInlined('verifyFailed');
  const { tokens, positional, escapes, named } = findPlaceholders(sql, dialect.sqlToolsDialect);
  if (named) return notInlined('namedPlaceholders');
  if (positional.length !== bindings.length) return notInlined('placeholderCount');

  const edits: Edit[] = escapes.map((index) => ({
    start: (tokens[index] as Token).start,
    end: (tokens[index + 1] as Token).end,
    text: '?',
    literal: false,
    at: 0,
  }));
  for (const [n, index] of positional.entries()) {
    const text = literalFor(dialect, bindings[n] as CodeBinding);
    if (text === null) return notInlined('unsupportedValue');
    const token = tokens[index] as Token;
    edits.push({ start: token.start, end: token.end, text, literal: true, at: 0 });
  }
  edits.sort((a, b) => a.start - b.start);

  let result = '';
  let from = 0;
  for (const edit of edits) {
    result += sql.slice(from, edit.start);
    edit.at = result.length;
    result += edit.text;
    from = edit.end;
  }
  result += sql.slice(from);

  if (!verified(result, tokens, edits, input)) return notInlined('verifyFailed');
  return {
    sql: result,
    inlined: true,
    ...(position === undefined ? {} : { position: mapPosition(position, edits) }),
  };
}

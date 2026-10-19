import type { CodeBinding, CodeInlineReason, CodeInlineResult } from '@suite/contracts';
import { splitStatements, tokenize, type Token } from '@suite/sql-tools';

import { literal, sqlDialect, type MockEngine } from '#mock-core/fixtures/engines';

// code.queries.inline in the mock (query-lens design §4.3; C6b plan, Task 3): C6b's algorithm with the mock's
// literal(). Find the placeholders, replace each with the dialect's literal, then verify that the result is one
// statement whose only changes are exactly one literal at each placeholder. It never runs SQL.

/** One input token, or Postgres's `??` (PDO's escape for the `?` operator), and what it becomes. */
interface Piece {
  start: number;
  end: number;
  text: string;
  placeholder: boolean;
  /** The token the output must hold here; a placeholder's literal is checked on its own. */
  expected: Pick<Token, 'type' | 'text'> | null;
}

/** `:name` in a dialect whose lexer reads it as `:` and a word (not the `::` cast). */
const isColonName = (tokens: Token[], i: number): boolean => {
  const colon = tokens[i]!;
  const name = tokens[i + 1];
  const before = tokens[i - 1];
  return (
    colon.text === ':' &&
    name?.type === 'identifier' &&
    name.start === colon.end &&
    !(before?.text.endsWith(':') && before.end === colon.start)
  );
};

/** The input as pieces, or the reason it can't be inlined. */
function piecesOf(sql: string, engine: MockEngine): Piece[] | CodeInlineReason {
  const tokens = tokenize(sql, sqlDialect(engine));
  const pieces: Piece[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const next = tokens[i + 1];
    if (token.type === 'parameter' && token.text === '?') {
      if (
        engine === 'postgres' &&
        next?.type === 'parameter' &&
        next.text === '?' &&
        next.start === token.end
      ) {
        pieces.push({ start: token.start, end: next.end, text: '?', placeholder: false, expected: next });
        i++;
      } else {
        pieces.push({ ...token, placeholder: true, expected: null });
      }
      continue;
    }
    // Named and numbered placeholders (`:id`, `$1`, `?1`): the event doesn't keep their names.
    if (token.type === 'parameter' || isColonName(tokens, i)) return 'namedPlaceholders';
    pieces.push({ ...token, placeholder: false, expected: token });
  }
  return pieces;
}

function literalFor(engine: MockEngine, value: CodeBinding): string | null {
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  // Postgres text can't hold NUL, so its literal() refuses it.
  if (engine === 'postgres' && typeof value === 'string' && value.includes('\0')) return null;
  try {
    return literal(engine, value);
  } catch {
    return null;
  }
}

const LITERAL_KEYWORDS = new Set(['null', 'true', 'false']);

/** Exactly one literal: a string, a number with an optional sign, NULL, TRUE or FALSE. */
function isLiteral(tokens: Token[]): boolean {
  const [first, second] = tokens;
  if (tokens.length === 2)
    return first?.type === 'operator' && first.text === '-' && second?.type === 'number';
  if (tokens.length !== 1 || !first) return false;
  return (
    first.type === 'string' ||
    first.type === 'number' ||
    (first.type === 'keyword' && LITERAL_KEYWORDS.has(first.text.toLowerCase()))
  );
}

/** The output tokens line up with the pieces: unchanged tokens, and one literal exactly where each placeholder was. */
function verified(
  sql: string,
  engine: MockEngine,
  placed: Array<Piece & { at: number; to: number }>,
): boolean {
  const tokens = tokenize(sql, sqlDialect(engine));
  if (splitStatements(sql, sqlDialect(engine)).length !== 1) return false;
  let k = 0;
  for (const piece of placed) {
    if (piece.expected) {
      const token = tokens[k++];
      if (
        token?.type !== piece.expected.type ||
        token.text !== piece.expected.text ||
        token.start !== piece.at
      )
        return false;
      continue;
    }
    const inside: Token[] = [];
    while (k < tokens.length && tokens[k]!.start < piece.to) inside.push(tokens[k++]!);
    if (inside[0]?.start !== piece.at || inside.at(-1)?.end !== piece.to) return false;
    if (!isLiteral(inside)) return false;
  }
  return k === tokens.length;
}

/** `position` in the input, moved by the length changes before it; inside a placeholder, the literal's start. */
function mapPosition(placed: Array<Piece & { at: number; to: number }>, position: number): number {
  let shift = 0;
  for (const piece of placed) {
    if (position < piece.start) break;
    if (position < piece.end)
      return piece.placeholder ? piece.at : Math.min(piece.at + (position - piece.start), piece.to);
    shift = piece.to - piece.end;
  }
  return position + shift;
}

export function inlineBindings(input: {
  sql: string;
  bindings: readonly CodeBinding[];
  engine: MockEngine;
  position?: number | undefined;
}): CodeInlineResult {
  const { sql, bindings, engine, position } = input;
  const at = position === undefined ? {} : { position };
  const refuse = (reason: CodeInlineReason): CodeInlineResult => ({ sql, inlined: false, reason, ...at });
  const pieces = piecesOf(sql, engine);
  if (typeof pieces === 'string') return refuse(pieces);
  if (pieces.filter((p) => p.placeholder).length !== bindings.length) return refuse('placeholderCount');
  const literals = bindings.map((value) => literalFor(engine, value));
  if (literals.some((l) => l === null)) return refuse('unsupportedValue');

  let out = '';
  let next = 0;
  const placed = pieces.map((piece) => {
    const text = piece.placeholder ? literals[next++]! : piece.text;
    const placedPiece = { ...piece, at: out.length, to: out.length + text.length };
    out += text;
    return placedPiece;
  });
  if (!verified(out, engine, placed)) return refuse('verifyFailed');
  return {
    sql: out,
    inlined: true,
    ...(position === undefined ? {} : { position: mapPosition(placed, position) }),
  };
}

import { ftError } from '@freetable/contracts';

import { significant, tokenize } from './tokenize';
import type { SqlDialect, StatementRange, Token } from './types';

// Placeholder splitter (WP 0.2): splits on `;` outside strings, quoted identifiers and comments. A range starts at
// the statement's first token that is not whitespace or a comment (a comment after the previous statement's `;`
// belongs to that line, not to the next statement) and ends before trailing whitespace. Statements that are only
// whitespace or comments are dropped. WP 1.4 adds DELIMITER, BEGIN … END bodies and the rest of its list.

interface Piece {
  range: StatementRange;
  /** Where the statement's delimiter ends, or `range.end` when there is none. */
  delimiterEnd: number;
}

function pieceOf(sql: string, tokens: Token[], base: number, delimiterEnd: number | null): Piece | null {
  const first = significant(tokens)[0];
  const last = tokens.findLast((token) => token.type !== 'whitespace');
  if (!first || !last) return null;
  const range = { start: base + first.start, end: base + last.end, text: sql.slice(first.start, last.end) };
  return { range, delimiterEnd: delimiterEnd === null ? range.end : base + delimiterEnd };
}

/** Splits `sql` into pieces. Returns the pieces ended by `;` and, separately, the tokens after the last one. */
function cut(
  sql: string,
  dialect: SqlDialect,
  base: number,
): { pieces: Piece[]; rest: Token[]; restStart: number } {
  const pieces: Piece[] = [];
  let current: Token[] = [];
  let restStart = 0;
  for (const token of tokenize(sql, dialect)) {
    if (token.type === 'punctuation' && token.text === ';') {
      const piece = pieceOf(sql, current, base, token.end);
      if (piece) pieces.push(piece);
      current = [];
      restStart = token.end;
    } else {
      current.push(token);
    }
  }
  return { pieces, rest: current, restStart };
}

function pieces(sql: string, dialect: SqlDialect): Piece[] {
  const { pieces: ended, rest } = cut(sql, dialect, 0);
  const last = pieceOf(sql, rest, 0, null);
  return last ? [...ended, last] : ended;
}

export function splitStatements(sql: string, dialect: SqlDialect): StatementRange[] {
  return pieces(sql, dialect).map((piece) => piece.range);
}

/**
 * The statement at a cursor offset: the statement whose range, including its delimiter, contains the cursor; or the
 * statement that ends on the cursor's line when only whitespace or comments follow it there; otherwise null.
 */
export function statementAt(sql: string, offset: number, dialect: SqlDialect): StatementRange | null {
  const all = pieces(sql, dialect);
  const inside = all.find((piece) => piece.range.start <= offset && offset <= piece.delimiterEnd);
  if (inside) return inside.range;
  const before = all.findLast((piece) => piece.delimiterEnd <= offset);
  if (!before) return null;
  const lineEnd = sql.indexOf('\n', before.delimiterEnd);
  const tail = sql.slice(before.delimiterEnd, lineEnd === -1 ? sql.length : lineEnd);
  const onSameLine = offset <= (lineEnd === -1 ? sql.length : lineEnd);
  return onSameLine && significant(tokenize(tail, dialect)).length === 0 ? before.range : null;
}

/**
 * Splits a script that arrives in chunks (SQL files, restores). Offsets are absolute across chunks. The placeholder
 * keeps the unfinished statement in memory and re-reads it on every push; WP 1.4 makes it incremental.
 */
export function createStatementStream(dialect: SqlDialect): {
  push(chunk: string): StatementRange[];
  end(): StatementRange[];
} {
  let buffer = '';
  let base = 0;
  let ended = false;
  return {
    push(chunk) {
      if (ended) throw ftError('INTERNAL', 'The statement stream has ended');
      buffer += chunk;
      const { pieces: complete, restStart } = cut(buffer, dialect, base);
      buffer = buffer.slice(restStart);
      base += restStart;
      return complete.map((piece) => piece.range);
    },
    end() {
      if (ended) return [];
      ended = true;
      const last = pieceOf(buffer, tokenize(buffer, dialect), base, null);
      buffer = '';
      return last ? [last.range] : [];
    },
  };
}

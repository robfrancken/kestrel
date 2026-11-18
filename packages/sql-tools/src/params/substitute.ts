import type { FoundParameter, StatementRange } from '../types';

// substituteParameters (WP 5.13, plan §2.5): one statement with its parameters replaced (by the driver's own
// placeholders, or by literals), and a map from offsets in the result back to the statement, for error markers.

export interface Substituted {
  sql: string;
  /** An offset in `sql` → the offset in the statement's own text; inside a replacement, that parameter's start. */
  originalOffset: (offset: number) => number;
}

/** A replacement's place in the result and in the statement (statement-relative). */
interface Span {
  from: number;
  to: number;
  originalFrom: number;
  originalTo: number;
}

/**
 * The statement with each of its parameters replaced by `replace(parameter, index)`, `index` counting from 0 within
 * this statement. `found` holds offsets in the text the statement was split from (findParameters over that text);
 * parameters outside the statement are ignored.
 */
export function substituteParameters(
  statement: StatementRange,
  found: readonly FoundParameter[],
  replace: (parameter: FoundParameter, index: number) => string,
): Substituted {
  const inside = found.filter((p) => p.start >= statement.start && p.end <= statement.end);
  const spans: Span[] = [];
  let sql = '';
  let at = 0;
  inside.forEach((parameter, index) => {
    const originalFrom = parameter.start - statement.start;
    sql += statement.text.slice(at, originalFrom);
    const replacement = replace(parameter, index);
    spans.push({
      from: sql.length,
      to: sql.length + replacement.length,
      originalFrom,
      originalTo: parameter.end - statement.start,
    });
    sql += replacement;
    at = parameter.end - statement.start;
  });
  sql += statement.text.slice(at);

  return {
    sql,
    originalOffset: (offset) => {
      let shift = 0;
      for (const span of spans) {
        if (offset < span.from) return offset + shift;
        if (offset < span.to) return span.originalFrom;
        shift += span.originalTo - span.originalFrom - (span.to - span.from);
      }
      return offset + shift;
    },
  };
}

import { suiteError } from '@suite/contracts';
import { tokenize } from '@suite/sql-tools';

import { refusedCallIn } from './refused';

// What a DuckDB session reads from a statement's text before DuckDB sees it (WP 5.4 plan §2.7): the calls and settings
// it refuses, and the command it reports. Pure: session.ts runs the statement.

const significant = (sql: string) =>
  tokenize(sql, 'duckdb').filter((t) => t.type !== 'whitespace' && t.type !== 'comment');

/** UNSUPPORTED for a statement that calls a refused function (refused.ts), or sets a setting for every session. */
export function refuseStatement(sql: string): void {
  const called = refusedCallIn(sql);
  if (called !== null)
    throw suiteError(
      'UNSUPPORTED',
      `DuckDB's ${called}() isn't allowed here: it changes the whole database, prints outside this session, or runs SQL from text.`,
    );
  const [first, second] = significant(sql).map((t) => t.text.toUpperCase());
  if ((first === 'SET' || first === 'RESET') && second === 'GLOBAL')
    throw suiteError(
      'UNSUPPORTED',
      'Settings here are per session: SET GLOBAL would change every session on this database.',
      {
        hint: 'Leave out GLOBAL.',
      },
    );
}

/**
 * QUERY_ERROR for text DuckDB reads as several statements. A PIVOT without an IN list is one statement to the safety
 * gate, but DuckDB first runs a statement of its own that lists the values, which no check here can see, so it is
 * refused too, with the fix (WP 5.4, review of #253).
 */
export function severalStatements(sql: string): Error {
  const pivot = significant(sql).some(
    (t) => (t.type === 'keyword' || t.type === 'identifier') && t.text.toUpperCase() === 'PIVOT',
  );
  return suiteError('QUERY_ERROR', 'Run one statement at a time', {
    hint: pivot
      ? "DuckDB runs a PIVOT without an IN list as two statements. List its values: PIVOT t ON col IN ('a', 'b')."
      : 'DuckDB read this text as more than one statement.',
  });
}

/** The statement's first keyword, or two for CREATE, DROP and ALTER (`CREATE TABLE`). */
export function commandOf(sql: string): string | null {
  const words = significant(sql)
    .filter((t) => t.type === 'keyword' || t.type === 'identifier')
    .map((t) => t.text.toUpperCase());
  const [first, second] = words;
  if (!first) return null;
  if ((first === 'CREATE' || first === 'DROP' || first === 'ALTER') && second) {
    const rest = words
      .slice(1)
      .filter((w) => w !== 'OR' && w !== 'REPLACE' && w !== 'TEMP' && w !== 'TEMPORARY');
    return `${first} ${rest[0] ?? second}`;
  }
  return first;
}

import { suiteError } from '@suite/contracts';
import { splitStatements, tokenize } from '@suite/sql-tools';

// What the session reads off a statement and its answer (WP 5.5 plan §2.6): one statement per request, the command
// the core shows, and an INSERT's row count.

/** Statements whose second word names what they act on: `ALTER TABLE`, `CREATE VIEW`. */
const TWO_WORDS = new Set([
  'CREATE',
  'DROP',
  'ALTER',
  'RENAME',
  'TRUNCATE',
  'ATTACH',
  'DETACH',
  'EXCHANGE',
  'UNDROP',
]);

export function commandOf(sql: string): string | null {
  const words = tokenize(sql, 'clickhouse')
    .filter((t) => t.type === 'keyword' || t.type === 'identifier')
    .slice(0, 4)
    .map((t) => t.text.toUpperCase())
    .filter(
      (word, i, all) =>
        !(word === 'OR' && all[i + 1] === 'REPLACE') && !(word === 'REPLACE' && all[i - 1] === 'OR'),
    );
  const [first, second] = words;
  if (first === undefined) return null;
  return TWO_WORDS.has(first) && second !== undefined ? `${first} ${second}` : first;
}

/** One statement, without its trailing `;` or `\G`. */
export function oneStatement(sql: string): string {
  const pieces = splitStatements(sql, 'clickhouse');
  if (pieces.length > 1) throw suiteError('QUERY_ERROR', 'Run one statement at a time');
  return pieces[0]?.text ?? sql;
}

export const written = (line: Record<string, string> | null | undefined): number | null => {
  const rows = Number(line?.written_rows);
  return line?.written_rows === undefined || !Number.isFinite(rows) ? null : rows;
};

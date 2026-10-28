import { suiteError } from '@suite/contracts';
import { explainedBatch, tokenize } from '@suite/sql-tools';

// What a session does with a statement before sending it (WP 5.3 plan §2.5). The core writes the same transaction
// control for every engine (`BEGIN`, `SAVEPOINT x`, …), none of which is T-SQL, and a plan-only `EXPLAIN <batch>`;
// each is an exact whole-statement form, so no valid batch changes meaning.

/** The most a batch may hold, in UTF-16 bytes as it is sent; sql-tools' SQL file stream stops at the same size. */
const MAX_BATCH_BYTES = 64 * 1024 * 1024;
/** A T-SQL savepoint name: at most 32 characters. */
const NAME = '([A-Za-z_][A-Za-z0-9_]{0,31})';
const TRANSLATIONS: [RegExp, string][] = [
  [/^BEGIN$/i, 'BEGIN TRANSACTION'],
  [new RegExp(`^SAVEPOINT\\s+${NAME}$`, 'i'), 'SAVE TRANSACTION $1'],
  [new RegExp(`^ROLLBACK\\s+TO\\s+SAVEPOINT\\s+${NAME}$`, 'i'), 'ROLLBACK TRANSACTION $1'],
];
/** T-SQL has no RELEASE: a savepoint lasts until its transaction ends. */
const RELEASE = new RegExp(`^RELEASE\\s+SAVEPOINT\\s+${NAME}$`, 'i');
/** The splitter leaves `GO <count>` as a piece of its own. */
const GO_COUNT = /^GO[ \t]+\d+[ \t]*(?:--.*)?$/i;

export type Prepared = { run: string } | { explain: string } | { noop: 'RELEASE' };

export function prepareBatch(sql: string): Prepared {
  if (sql.length * 2 > MAX_BATCH_BYTES)
    throw suiteError('QUERY_ERROR', 'This batch is too large to send at once.', {
      hint: 'Put GO lines between its statements.',
    });
  const statement = sql.trim().replace(/;$/, '').trimEnd();
  if (GO_COUNT.test(statement))
    throw suiteError('QUERY_ERROR', "GO with a count repeats a batch, which isn't supported.", {
      hint: 'Use a WHILE loop.',
    });
  if (RELEASE.test(statement)) return { noop: 'RELEASE' };
  for (const [pattern, replacement] of TRANSLATIONS)
    if (pattern.test(statement)) return { run: statement.replace(pattern, replacement) };
  const explained = explainedBatch(sql, 'sqlserver');
  return explained === null ? { run: sql } : { explain: explained };
}

/**
 * The batch's first statement's first keyword, or two for CREATE, ALTER and DROP (`CREATE TABLE`). It reads only the
 * batch's start: a batch may hold 64 MB.
 */
export function commandOf(sql: string): string | null {
  const words = tokenize(sql.slice(0, 4096), 'sqlserver')
    .filter((token) => token.type === 'keyword' || token.type === 'identifier')
    .slice(0, 4)
    .map((token) => token.text.toUpperCase());
  const [first, second] = words;
  if (!first) return null;
  if (first !== 'CREATE' && first !== 'ALTER' && first !== 'DROP') return first;
  const object = second === 'OR' ? words[3] : second;
  return object ? `${first} ${object}` : first;
}

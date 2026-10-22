import { suiteError, type CellKind, type CellValue, type SuiteErrorException } from '@suite/contracts';

// The plain SQL the fake engine understands without a trailer: transaction control, its own functions, SET TIME
// ZONE, EXPLAIN, and `SELECT <literal> [AS name], …`, where a literal may be a `?` placeholder bound to the next
// parameter. Anything else is a syntax error at the first token, with a position, like a real server's.

export type PlainStatement =
  | { kind: 'begin' | 'commit' | 'rollback' | 'set' }
  | { kind: 'sleep'; seconds: number }
  | { kind: 'cancel' | 'terminate'; backendId: string; startedAt: string | null }
  | { kind: 'notice'; message: string }
  | { kind: 'explain'; sql: string }
  | { kind: 'literals'; columns: { name: string; value: CellValue }[] };

/** A QUERY_ERROR at `offset` in `sql`, with 1-based line and column. */
export function syntaxError(sql: string, offset: number, near: string): SuiteErrorException {
  const before = sql.slice(0, offset);
  const line = before.split('\n').length;
  const column = offset - before.lastIndexOf('\n');
  return suiteError('QUERY_ERROR', `syntax error at or near "${near}"`, {
    engineCode: '42601',
    position: { offset, line, column },
  });
}

/** INVALID_INPUT for parameters that don't match the statement's placeholders. */
export function parameterMismatch(placeholders: number, params: number): SuiteErrorException {
  return suiteError(
    'INVALID_INPUT',
    `The statement has ${placeholders} placeholders, but ${params} parameters were given.`,
  );
}

/** The kind of column a literal or bound value reads as. */
export function literalKind(value: CellValue): CellKind {
  if (value === null || typeof value === 'string') return 'text';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (value.$t === 'bytes') return 'binary';
  if (value.$t === 'large') return value.kind;
  return value.$t;
}

function parseLiterals(sql: string, start: number, params: readonly CellValue[]): PlainStatement {
  const columns: { name: string; value: CellValue }[] = [];
  let bound = 0;
  let i = start;
  const skipSpace = (): void => {
    while (i < sql.length && /\s/.test(sql[i] ?? '')) i++;
  };
  const fail = (): never => {
    const near = /^\S*/.exec(sql.slice(i))?.[0] ?? '';
    throw syntaxError(sql, i, near === '' ? 'end of input' : near);
  };
  for (;;) {
    skipSpace();
    let value: CellValue;
    if (sql[i] === '?') {
      value = params[bound] ?? null;
      bound++;
      i++;
    } else if (sql[i] === "'") {
      let text = '';
      i++;
      for (;;) {
        if (i >= sql.length) fail();
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            text += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        text += sql[i];
        i++;
      }
      value = text;
    } else {
      const word = /^(-?\d+(?:\.\d+)?|NULL|TRUE|FALSE)\b/i.exec(sql.slice(i))?.[0];
      if (word === undefined) return fail();
      const upper = word.toUpperCase();
      value = upper === 'NULL' ? null : upper === 'TRUE' ? true : upper === 'FALSE' ? false : Number(word);
      i += word.length;
    }
    skipSpace();
    let name = '?column?';
    if (/^AS\b/i.test(sql.slice(i))) {
      i += 2;
      skipSpace();
      const quoted = /^"((?:[^"]|"")*)"/.exec(sql.slice(i));
      const bare = /^[A-Za-z_][\w$]*/.exec(sql.slice(i));
      if (quoted) {
        name = (quoted[1] ?? '').replaceAll('""', '"');
        i += quoted[0].length;
      } else if (bare) {
        name = bare[0].toLowerCase();
        i += bare[0].length;
      } else fail();
      skipSpace();
    }
    columns.push({ name, value });
    if (sql[i] === ',') {
      i++;
      continue;
    }
    if (i < sql.length) return fail();
    if (bound !== params.length) throw parameterMismatch(bound, params.length);
    return { kind: 'literals', columns };
  }
}

/**
 * Parses one plain statement, binding `params` to its placeholders, or throws QUERY_ERROR with a position (or
 * INVALID_INPUT when the parameters and placeholders differ in number).
 */
export function parsePlain(input: string, params: readonly CellValue[] = []): PlainStatement {
  const statement = parseStatement(input, params);
  if (statement.kind !== 'literals' && params.length > 0) throw parameterMismatch(0, params.length);
  return statement;
}

function parseStatement(input: string, params: readonly CellValue[]): PlainStatement {
  const sql = input.replace(/[\s;]+$/, '');
  const lead = /^\s*/.exec(sql)?.[0].length ?? 0;
  const body = sql.slice(lead);
  if (/^(BEGIN|START TRANSACTION)$/i.test(body)) return { kind: 'begin' };
  if (/^(COMMIT|END)$/i.test(body)) return { kind: 'commit' };
  if (/^ROLLBACK$/i.test(body)) return { kind: 'rollback' };
  if (/^SET\s+TIME\s+ZONE\s+/i.test(body)) return { kind: 'set' };
  if (/^EXPLAIN\s/i.test(body)) return { kind: 'explain', sql: body.slice(8) };
  const sleep = /^SELECT\s+fake_sleep\(\s*(\d+(?:\.\d+)?)\s*\)$/i.exec(body);
  if (sleep) return { kind: 'sleep', seconds: Number(sleep[1]) };
  const cancel = /^SELECT\s+fake_(cancel|terminate)\(\s*'?([\w-]+)'?\s*(?:,\s*'((?:[^']|'')*)'\s*)?\)$/i.exec(
    body,
  );
  if (cancel)
    return {
      kind: cancel[1]?.toLowerCase() === 'terminate' ? 'terminate' : 'cancel',
      backendId: cancel[2] ?? '',
      startedAt: cancel[3] === undefined ? null : cancel[3].replaceAll("''", "'"),
    };
  const notice = /^SELECT\s+fake_notice\('((?:[^']|'')*)'\)$/is.exec(body);
  if (notice) return { kind: 'notice', message: (notice[1] ?? '').replaceAll("''", "'") };
  const select = /^SELECT\s+/i.exec(body);
  if (select) return parseLiterals(sql, lead + select[0].length, params);
  const first = /^\S*/.exec(body)?.[0] ?? '';
  throw syntaxError(sql, lead, first === '' ? 'end of input' : first);
}

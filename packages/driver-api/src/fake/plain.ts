import { suiteError, type CellValue, type SuiteErrorException } from '@suite/contracts';

// The plain SQL the fake engine understands without a trailer: transaction control, its own functions, SET TIME
// ZONE, EXPLAIN, and `SELECT <literal> [AS name], …`. Anything else is a syntax error at the first token, with a
// position, like a real server's.

export type PlainStatement =
  | { kind: 'begin' | 'commit' | 'rollback' | 'set' }
  | { kind: 'sleep'; seconds: number }
  | { kind: 'cancel' | 'terminate'; backendId: string }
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

function parseLiterals(sql: string, start: number): PlainStatement {
  const columns: { name: string; value: CellValue }[] = [];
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
    if (sql[i] === "'") {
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
    if (i >= sql.length) return { kind: 'literals', columns };
    return fail();
  }
}

/** Parses one plain statement, or throws QUERY_ERROR with a position. */
export function parsePlain(input: string): PlainStatement {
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
  const cancel = /^SELECT\s+fake_(cancel|terminate)\(\s*'?([\w-]+)'?\s*\)$/i.exec(body);
  if (cancel)
    return {
      kind: cancel[1]?.toLowerCase() === 'terminate' ? 'terminate' : 'cancel',
      backendId: cancel[2] ?? '',
    };
  const notice = /^SELECT\s+fake_notice\('((?:[^']|'')*)'\)$/is.exec(body);
  if (notice) return { kind: 'notice', message: (notice[1] ?? '').replaceAll("''", "'") };
  const select = /^SELECT\s+/i.exec(body);
  if (select) return parseLiterals(sql, lead + select[0].length);
  const first = /^\S*/.exec(body)?.[0] ?? '';
  throw syntaxError(sql, lead, first === '' ? 'end of input' : first);
}

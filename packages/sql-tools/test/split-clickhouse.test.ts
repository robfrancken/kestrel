import { describe, expect, it } from 'vitest';

import { countStatements, createStatementStream, splitStatements, statementAt } from '../src';
import type { StatementRange } from '../src/types';

// WP 5.5 PR 2 (plan §2.10): ClickHouse's statements end at `;` or `\G` outside strings, quoted names, heredocs and
// comments; test/corpus/clickhouse/splitting.cases.sql pins each kind. Here: the stream, which must split alike however
// the text arrives, and an unclosed heredoc opener, which the lexer only knows is one at the end of the input.

const texts = (sql: string): string[] => splitStatements(sql, 'clickhouse').map((range) => range.text);

function streamed(sql: string, size: number): StatementRange[] {
  const stream = createStatementStream('clickhouse');
  const out: StatementRange[] = [];
  for (let at = 0; at < sql.length; at += size) out.push(...stream.push(sql.slice(at, at + size)));
  return [...out, ...stream.end()];
}

describe('clickhouse statements', () => {
  const script = [
    "SELECT 'a\\';\\G' AS s;",
    'SELECT ‘;’, “;\\G”, `b\\`;` FROM t\\G',
    'SELECT $$;$$, $t$\\G$t$, $1$;$1$, a$$b; -- ;',
    'SELECT 1 /* /* ; */ \\G */ // ;\n;',
    '# ;',
    '#!x ;',
    'SELECT 1 #x;',
    'SELECT 1a$$;$$, é$$;$$;',
    'SELECT $$; SELECT 2\\G',
    'SELECT $t$x;',
  ].join('\n');

  it('splits a script at each delimiter outside quotes, heredocs and comments', () => {
    expect(texts(script)).toEqual([
      "SELECT 'a\\';\\G' AS s",
      'SELECT ‘;’, “;\\G”, `b\\`;` FROM t',
      'SELECT $$;$$, $t$\\G$t$, $1$;$1$, a$$b',
      'SELECT 1 /* /* ; */ \\G */ // ;',
      'SELECT 1 #x',
      'SELECT 1a$$;$$, é$$;$$',
      'SELECT $$',
      'SELECT 2',
      'SELECT $t$x',
    ]);
    expect(countStatements(script, 'clickhouse')).toBe(9);
  });

  it.each([1, 2, 3, 7])(
    'gives the same statements when the script arrives %i characters at a time',
    (size) => {
      expect(streamed(script, size)).toEqual(splitStatements(script, 'clickhouse'));
    },
  );

  it('reads an unclosed heredoc opener as a $ only once the whole text is in', () => {
    const sql = 'SELECT $$; SELECT 2; SELECT 3';
    expect(texts(sql)).toEqual(['SELECT $$', 'SELECT 2', 'SELECT 3']);
    expect(streamed(sql, 4)).toEqual(splitStatements(sql, 'clickhouse'));
    // Closed later, it is one heredoc.
    expect(texts(`${sql}$$`)).toEqual([`${sql}$$`]);
  });

  it('reads a heredoc opener of servers before 25.8 alike however the text arrives', () => {
    const sql = "SELECT $;$ ; DROP TABLE t; $;$; SELECT $x, 'a;b' FROM t; SELECT $-$ 1";
    expect(texts(sql)).toEqual([
      'SELECT $;$',
      'DROP TABLE t',
      '$',
      '$',
      "SELECT $x, 'a;b' FROM t",
      'SELECT $-$ 1',
    ]);
    for (const size of [1, 2, 5])
      expect(streamed(sql, size), `${size}`).toEqual(splitStatements(sql, 'clickhouse'));
  });

  it('finds the statement at a cursor after \\G', () => {
    expect(statementAt('SELECT 1\\G SELECT 2', 9, 'clickhouse')?.text).toBe('SELECT 1');
    expect(statementAt('SELECT 1\\G SELECT 2', 12, 'clickhouse')?.text).toBe('SELECT 2');
  });
});

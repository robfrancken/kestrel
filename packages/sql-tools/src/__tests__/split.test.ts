import { isFtError } from '@freetable/contracts';
import { describe, expect, it } from 'vitest';

// Tests of the WP 0.2 placeholder. WP 1.4 owns this package and may rewrite them around its corpus; the API pins live
// in api.test.ts.

import { createStatementStream, splitStatements, statementAt, type SqlDialect } from '../index';

const texts = (sql: string, dialect: SqlDialect = 'postgres'): string[] =>
  splitStatements(sql, dialect).map((range) => range.text);

describe('splitStatements', () => {
  it('splits on semicolons and reports ranges without the delimiter or surrounding whitespace', () => {
    expect(splitStatements('SELECT 1;  SELECT 2;\n', 'postgres')).toEqual([
      { start: 0, end: 8, text: 'SELECT 1' },
      { start: 11, end: 19, text: 'SELECT 2' },
    ]);
  });

  it('keeps a final statement without a semicolon', () => {
    expect(texts('SELECT 1; SELECT 2')).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('starts a range at the first token that is not whitespace or a comment', () => {
    expect(splitStatements('SELECT 1; -- about two\n/* really */ SELECT 2', 'postgres')).toEqual([
      { start: 0, end: 8, text: 'SELECT 1' },
      { start: 36, end: 44, text: 'SELECT 2' },
    ]);
  });

  it('drops statements that are only whitespace or comments', () => {
    expect(texts(';;  ; -- nothing here\n; /* or here */ ;SELECT 1;')).toEqual(['SELECT 1']);
    expect(texts('')).toEqual([]);
  });

  it.each<[SqlDialect, string, string[]]>([
    ['postgres', "SELECT ';' AS a; SELECT 2", ["SELECT ';' AS a", 'SELECT 2']],
    ['postgres', "SELECT 'it''s; fine'; SELECT 2", ["SELECT 'it''s; fine'", 'SELECT 2']],
    ['postgres', 'SELECT 1 AS "a;b"; SELECT 2', ['SELECT 1 AS "a;b"', 'SELECT 2']],
    ['postgres', 'SELECT 1 -- a; comment\n; SELECT 2', ['SELECT 1 -- a; comment', 'SELECT 2']],
    ['postgres', 'SELECT /* a; b */ 1; SELECT 2', ['SELECT /* a; b */ 1', 'SELECT 2']],
    ['postgres', "SELECT E'a\\';b'; SELECT 2", ["SELECT E'a\\';b'", 'SELECT 2']],
    [
      'postgres',
      'CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql; SELECT 2',
      ['CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql', 'SELECT 2'],
    ],
    [
      // `AS$$` (no space) is legal Postgres; `$` must not be treated as a word-continuation character here, or the
      // dollar quote's opening tag gets swallowed into the preceding word and the statement splits wrongly.
      'postgres',
      'CREATE FUNCTION f() RETURNS int AS$$ SELECT 1; $$ LANGUAGE sql; SELECT 2',
      ['CREATE FUNCTION f() RETURNS int AS$$ SELECT 1; $$ LANGUAGE sql', 'SELECT 2'],
    ],
    ['postgres', 'SELECT $body$ ; $body$; SELECT 2', ['SELECT $body$ ; $body$', 'SELECT 2']],
    ['mysql', "SELECT 'a\\';b'; SELECT 2", ["SELECT 'a\\';b'", 'SELECT 2']],
    ['mysql', 'SELECT `a;b` FROM t; SELECT 2', ['SELECT `a;b` FROM t', 'SELECT 2']],
    ['mysql', 'SELECT 1 # a; comment\n; SELECT 2', ['SELECT 1 # a; comment', 'SELECT 2']],
    ['mysql', 'SELECT "a;b"; SELECT 2', ['SELECT "a;b"', 'SELECT 2']],
    ['sqlite', 'SELECT [a;b] FROM t; SELECT 2', ['SELECT [a;b] FROM t', 'SELECT 2']],
  ])('does not split inside quotes or comments (%s: %s)', (dialect, sql, expected) => {
    expect(texts(sql, dialect)).toEqual(expected);
  });

  it('treats an unterminated string as running to the end', () => {
    expect(texts("SELECT 'abc; SELECT 2")).toEqual(["SELECT 'abc; SELECT 2"]);
  });
});

describe('statementAt', () => {
  const sql = 'SELECT 1;  -- first\nSELECT 2;\n\nSELECT 3';
  const at = (offset: number): string | null => statementAt(sql, offset, 'postgres')?.text ?? null;

  it('returns the statement containing the cursor, including its delimiter', () => {
    expect(at(0)).toBe('SELECT 1');
    expect(at(8)).toBe('SELECT 1');
    expect(at(9)).toBe('SELECT 1');
    expect(at(25)).toBe('SELECT 2');
    expect(at(sql.length)).toBe('SELECT 3');
  });

  it('returns the statement ending on the cursor’s line when only whitespace or comments follow', () => {
    expect(at(10)).toBe('SELECT 1');
    expect(at(19)).toBe('SELECT 1');
  });

  it('returns null on a line of its own', () => {
    expect(at(30)).toBeNull();
    expect(statementAt('', 0, 'postgres')).toBeNull();
    expect(statementAt('  \n  ', 3, 'postgres')).toBeNull();
  });
});

describe('createStatementStream', () => {
  const script = [
    "INSERT INTO t VALUES (1, 'a;b');",
    '-- a comment; with a semicolon',
    'CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql;',
    '/* block; */ UPDATE t SET b = "x;y" WHERE a = 1;',
    "SELECT E'\\';' ;;",
    'SELECT 2',
  ].join('\n');

  const streamed = (chunks: string[]): ReturnType<typeof splitStatements> => {
    const stream = createStatementStream('postgres');
    return [...chunks.flatMap((chunk) => stream.push(chunk)), ...stream.end()];
  };

  it('returns absolute offsets across chunks', () => {
    const stream = createStatementStream('postgres');
    expect(stream.push('SELECT 1; SEL')).toEqual([{ start: 0, end: 8, text: 'SELECT 1' }]);
    expect(stream.push('ECT 2; SELECT')).toEqual([{ start: 10, end: 18, text: 'SELECT 2' }]);
    expect(stream.end()).toEqual([{ start: 20, end: 26, text: 'SELECT' }]);
  });

  it('matches the one-shot split for every chunk size', () => {
    const expected = splitStatements(script, 'postgres');
    expect(expected).toHaveLength(5);
    for (let size = 1; size <= script.length; size++) {
      const chunks = Array.from({ length: Math.ceil(script.length / size) }, (_, i) =>
        script.slice(i * size, (i + 1) * size),
      );
      expect(streamed(chunks), `chunk size ${size}`).toEqual(expected);
    }
  });

  it('refuses chunks after end() with an FtError', () => {
    const stream = createStatementStream('sqlite');
    expect(stream.end()).toEqual([]);
    let error: unknown;
    try {
      stream.push('SELECT 1');
    } catch (caught) {
      error = caught;
    }
    expect(isFtError(error)).toBe(true);
    expect(error).toMatchObject({ code: 'INTERNAL' });
  });
});

import { isSuiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createStatementStream, findParameters, splitStatements, statementAt, tokenize } from '../src';
import type { StatementRange } from '../src/types';

// WP 5.3 PR 2 (MSSQL-3): SQL Server runs batches, so the sqlserver dialect splits scripts at GO lines only. A `;` ends
// a T-SQL statement, never a batch. Where the splitter's other rules differ, test/corpus/sqlserver pins them.

const texts = (sql: string): string[] => splitStatements(sql, 'sqlserver').map((range) => range.text);

function streamed(sql: string, size: number): StatementRange[] {
  const stream = createStatementStream('sqlserver');
  const out: StatementRange[] = [];
  for (let at = 0; at < sql.length; at += size) out.push(...stream.push(sql.slice(at, at + size)));
  return [...out, ...stream.end()];
}

describe('GO batches', () => {
  it('ends a batch at a GO line, which belongs to no batch', () => {
    expect(texts('SELECT 1;\nSELECT 2;\nGO\nSELECT 3')).toEqual(['SELECT 1;\nSELECT 2;', 'SELECT 3']);
  });

  it('never ends a batch at a semicolon', () => {
    const script = 'DECLARE @id int = 2; SELECT * FROM t WHERE id = @id;';
    expect(texts(script)).toEqual([script]);
  });

  it.each(['go', '  GO  ', 'GO -- done', '\tGo\r'])('reads %j alone on its line as a GO line', (line) => {
    expect(texts(`SELECT 1\n${line}\nSELECT 2`)).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('reads GO at the end of the script without a newline, at its start, and twice in a row', () => {
    expect(texts('SELECT 1\nGO')).toEqual(['SELECT 1']);
    expect(texts('GO\nSELECT 1\nGO\n\nGO\n')).toEqual(['SELECT 1']);
  });

  it.each([
    ["an N'…' string", "SELECT N'\nGO\n'"],
    ['a bracketed name', 'SELECT [a\nGO\n]'],
    ['a double-quoted name', 'SELECT "a\nGO\n"'],
    ['a block comment', 'SELECT 1 /*\nGO\n*/'],
    ['a nested block comment', 'SELECT 1 /* /* */\nGO\n*/'],
    ['a line with more on it', 'SELECT 1 GO'],
    ['a line after a block comment', 'SELECT 1\n/* c */ GO'],
    ['a line where text follows', 'SELECT 1\nGO x'],
    ['a longer word', 'SELECT 1\nGOTO x'],
  ])('reads no GO line in %s', (_, sql) => {
    expect(texts(sql)).toEqual([sql]);
  });

  it('makes GO <count> a piece of its own', () => {
    expect(texts('SELECT 1\nGO 5\nSELECT 2')).toEqual(['SELECT 1', 'GO 5', 'SELECT 2']);
    expect(texts('SELECT 1\n  GO 5 -- five times')).toEqual(['SELECT 1', 'GO 5']);
  });

  it('gives the same batches when the script arrives one character at a time', () => {
    const script = "SELECT 'a\nGO\n' AS x;\nGO\n/* c */\n  go -- c\nGO 2\nDECLARE @x int = 1\nSELECT @x\ngo";
    const expected = splitStatements(script, 'sqlserver');
    expect(expected.map((range) => range.text)).toEqual([
      "SELECT 'a\nGO\n' AS x;",
      'GO 2',
      'DECLARE @x int = 1\nSELECT @x',
    ]);
    for (const size of [1, 2, 3, 5, 8]) expect(streamed(script, size), `size ${size}`).toEqual(expected);
  });

  it('finds the batch around a cursor', () => {
    const script = 'SELECT 1\nSELECT 2\nGO\nSELECT 3';
    expect(statementAt(script, script.indexOf('SELECT 2'), 'sqlserver')?.text).toBe('SELECT 1\nSELECT 2');
    expect(statementAt(script, script.indexOf('GO') + 2, 'sqlserver')?.text).toBe('SELECT 1\nSELECT 2');
    expect(statementAt(script, script.length, 'sqlserver')?.text).toBe('SELECT 3');
  });
});

describe('the piece cap', () => {
  // 32 characters, so 16,384 lines are 1 MB in UTF-16, as the driver counts.
  const LINE = 'INSERT INTO t VALUES (1000000);\n';
  const MB = LINE.repeat(16_384);

  // Each streams more than 64 MB.
  const SLOW = { timeout: 60_000 };

  it('fails a stream as soon as the piece it holds passes 64 MB without a GO line', SLOW, () => {
    const stream = createStatementStream('sqlserver');
    let pushed = 0;
    let error: unknown;
    try {
      for (; pushed < 100; pushed++) stream.push(MB);
    } catch (caught) {
      error = caught;
    }
    expect(pushed).toBe(64);
    expect(isSuiteError(error)).toBe(true);
    expect(error).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'This script has more than 64 MB without a GO line. Put GO lines between its statements.',
    });
  });

  it('streams a longer script with a GO line every 1,000 statements to the end', SLOW, () => {
    const chunk = `${LINE.repeat(1_000)}GO\n`.repeat(16);
    const stream = createStatementStream('sqlserver');
    let batches = 0;
    for (let i = 0; i < 70; i++) batches += stream.push(chunk).length;
    batches += stream.end().length;
    expect(batches).toBe(70 * 16);
  });

  it('caps no other dialect', SLOW, () => {
    const stream = createStatementStream('generic');
    expect(stream.push('SELECT 1 '.repeat(3_800_000))).toEqual([]);
    expect(stream.end()).toHaveLength(1);
  });
});

describe('T-SQL lexing', () => {
  const tokens = (sql: string): { type: string; text: string }[] =>
    tokenize(sql, 'sqlserver')
      .filter((token) => token.type !== 'whitespace')
      .map(({ type, text }) => ({ type, text }));

  it('reads temporary tables and variables as identifiers', () => {
    expect(tokens('#t ##t @x @@ROWCOUNT')).toEqual([
      { type: 'identifier', text: '#t' },
      { type: 'identifier', text: '##t' },
      { type: 'identifier', text: '@x' },
      { type: 'identifier', text: '@@ROWCOUNT' },
    ]);
  });

  it("reads N'it''s' as one string", () => {
    expect(tokens("N'it''s'")).toEqual([{ type: 'string', text: "N'it''s'" }]);
  });

  it('finds no parameter in $action, money literals or SCHEMA::dbo', () => {
    expect(findParameters('SELECT $action, $1.50, $1 FROM t', 'sqlserver')).toEqual([]);
    expect(findParameters('ALTER AUTHORIZATION ON SCHEMA::dbo TO u', 'sqlserver')).toEqual([]);
    expect(findParameters('SELECT :a, ? FROM t', 'sqlserver').map((found) => found.text)).toEqual([
      ':a',
      '?',
    ]);
  });
});

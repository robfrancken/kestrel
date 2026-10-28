import { describe, expect, it } from 'vitest';

import { classify, opensFiles } from '../src';
import type { SqlDialect } from '../src/types';

// WP 5.3 PR 2 (MSSQL-3, MSSQL-5). test/corpus/sqlserver/classify.cases.sql holds a case per row of the plan's §2.12
// table; these are the rules that reach past one dialect.

describe('side-effect calls, anywhere in any statement (§2.12)', () => {
  // Before WP 5.3 only a query's own calls counted. Each of these was a write or ddl; the wider scan can only turn a
  // result into unknown, keeping its reasons.
  it.each<[SqlDialect, string, string[]]>([
    ['postgres', "INSERT INTO t VALUES (nextval('s'))", ['unknownStatement']],
    ['postgres', "UPDATE t SET a = nextval('s')", ['missingWhere', 'unknownStatement']],
    ['postgres', "ALTER TABLE t ALTER COLUMN id SET DEFAULT nextval('s')", ['unknownStatement']],
    ['postgres', "WITH x AS (SELECT 1) INSERT INTO t SELECT setval('s', 1) FROM x", ['unknownStatement']],
    ['duckdb', "CREATE TABLE t AS SELECT nextval('s') AS id", ['unknownStatement']],
    ['sqlite', "INSERT INTO t VALUES (load_extension('x'))", ['unknownStatement']],
    ['generic', 'INSERT INTO t VALUES (NEXT VALUE FOR s)', ['unknownStatement']],
  ])('%s: %s is unknown', (dialect, sql, reasons) => {
    expect(classify(sql, dialect)).toEqual({
      kind: 'unknown',
      destructive: reasons.length > 1,
      reasons,
      returnsRows: false,
    });
  });

  it('finds NEXT VALUE FOR only as the phrase', () => {
    expect(classify('SELECT next, value, "for" FROM t', 'generic').kind).toBe('read');
    expect(classify('SELECT [next] FROM t', 'sqlserver').kind).toBe('read');
  });
});

// The coverage gate (100% of src/classify.ts) found these DuckDB paths untested before WP 5.3.
describe('duckdb forms without a statement', () => {
  it('finds none behind a PREPARE without AS, an EXPLAIN alone, or an unclosed EXPLAIN option list', () => {
    expect(opensFiles("PREPARE p COPY t TO '/tmp/x.csv'", 'duckdb')).toBe(false);
    expect(classify('EXPLAIN', 'duckdb').kind).toBe('unknown');
    expect(classify('EXPLAIN (ANALYZE', 'duckdb').kind).toBe('unknown');
  });
});

describe('sqlserver', () => {
  it('opens no file of this computer: BULK INSERT and OPENROWSET run on the server', () => {
    for (const sql of ["BULK INSERT t FROM 'c:\\x.csv'", "SELECT * FROM OPENROWSET(BULK 'x', SINGLE_CLOB) a"])
      expect(opensFiles(sql, 'sqlserver'), sql).toBe(false);
  });

  it('reads @x, #t and [select] as names, never as statement starts', () => {
    expect(classify('SELECT @select, [delete] FROM #update', 'sqlserver')).toEqual({
      kind: 'read',
      destructive: false,
      reasons: [],
      returnsRows: true,
    });
  });

  it('keeps BEGIN a transaction only when it is the whole batch', () => {
    expect(classify('BEGIN', 'sqlserver').kind).toBe('transaction');
    expect(classify('BEGIN PRINT 1 END', 'sqlserver').kind).toBe('read');
  });
});

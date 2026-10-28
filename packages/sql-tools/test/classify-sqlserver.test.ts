import { describe, expect, it } from 'vitest';

import { classify, explainedBatch, opensFiles } from '../src';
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

describe('explainedBatch (review of #431)', () => {
  it('gives the batch after a leading EXPLAIN and an explainable word', () => {
    expect(explainedBatch('EXPLAIN SELECT 1 DELETE FROM t', 'sqlserver')).toBe('SELECT 1 DELETE FROM t');
    expect(
      explainedBatch('  /* plan */ explain\n  WITH c AS (SELECT 1 a) SELECT * FROM c', 'sqlserver'),
    ).toBe('WITH c AS (SELECT 1 a) SELECT * FROM c');
    expect(explainedBatch('EXPLAIN EXECUTE p', 'sqlserver')).toBe('EXECUTE p');
  });

  it('is null for a dialect without batches', () => {
    expect(explainedBatch('EXPLAIN SELECT 1', 'postgres')).toBeNull();
  });

  it('is null anywhere else, so the batch runs as written and the gate classifies it so', () => {
    for (const sql of [
      'SELECT 1',
      "SELECT 'EXPLAIN SELECT 1'",
      'SELECT 1; EXPLAIN SELECT 1',
      "SELECT 1; EXPLAIN: EXECUTE xp_cmdshell 'whoami'",
      'EXPLAIN: UPDATE t SET a = 1',
      'EXPLAIN ANALYZE SELECT 1',
      'EXPLAIN',
      '[EXPLAIN] SELECT 1',
    ])
      expect(explainedBatch(sql, 'sqlserver'), sql).toBeNull();
  });
});

describe('statements found in linear time (review of #431)', () => {
  // Before the fix, each FETCH after ROWS searched its whole statement again for OFFSET.
  const cpuMs = (sql: string): number => {
    const started = process.cpuUsage();
    classify(sql, 'sqlserver');
    const cpu = process.cpuUsage(started);
    return (cpu.user + cpu.system) / 1000;
  };
  const batch = (n: number) =>
    `SELECT a FROM t ORDER BY ${'a,'.repeat(n)}a OFFSET 0 ROWS ${'FETCH NEXT 1 ROWS '.repeat(n)}`;

  it('reads many OFFSET … FETCH continuations in time proportional to their number', () => {
    cpuMs(batch(1000)); // warm up
    const small = cpuMs(batch(10_000));
    const large = cpuMs(batch(40_000));
    expect(large).toBeLessThan(Math.max(small, 5) * 12);
    expect(large).toBeLessThan(2000);
  });
});

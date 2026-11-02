import type { Classification } from '@suite/contracts';
import { describe, expect, expectTypeOf, it } from 'vitest';

import * as sqlTools from '../index';
import type {
  FoundParameter,
  ParameterStyle,
  SqlDialect,
  StatementRange,
  TableSource,
  Token,
} from '../index';

// Pins the public API to spec 02 §8. WP 1.4 replaces the internals; these tests must keep passing unchanged.
describe('@suite/sql-tools API (spec 02 §8)', () => {
  it('exports exactly the spec’s functions', () => {
    expect(Object.keys(sqlTools).sort()).toEqual([
      'STARTUP_SQL_MAX_STATEMENTS',
      'addRow',
      'axisOf',
      'breaksEscaping',
      'chartProblem',
      'chartProblemError',
      'classify',
      'countStatements',
      'createStatementStream',
      'dialectOfEngine',
      'explainedBatch',
      'findParameters',
      'formatSql',
      'historyParameters',
      'isClosedIdentifier',
      'newTallies',
      'opensFiles',
      'parametersFor',
      'parametersKey',
      'pointsPerSeries',
      'quoteIdentifier',
      'quoteName',
      'resolveSources',
      'roleOf',
      'sideEffectCalls',
      'splitStatements',
      'startupProblems',
      'statementAt',
      'statementsIn',
      'substituteParameters',
      'tallyValue',
      'toCategory',
      'toNumber',
      'toTime',
      'tokenize',
      'unquoteIdentifier',
      'usedParameters',
    ]);
  });

  it('has the spec’s types and signatures', () => {
    expectTypeOf<SqlDialect>().toEqualTypeOf<
      | 'postgres'
      | 'mysql'
      | 'mariadb'
      | 'sqlite'
      | 'generic'
      | 'duckdb'
      | 'sqlserver'
      | 'cockroachdb'
      | 'redshift'
      | 'clickhouse'
    >();
    expectTypeOf<StatementRange>().toEqualTypeOf<{ start: number; end: number; text: string }>();
    // WP 4.1, for WP 5.13's findParameters.
    expectTypeOf<ParameterStyle>().toEqualTypeOf<
      'colonName' | 'dollarNumber' | 'questionMark' | 'dollarBrace'
    >();
    expectTypeOf<FoundParameter>().toEqualTypeOf<{
      key: string;
      style: ParameterStyle;
      start: number;
      end: number;
      text: string;
    }>();
    expectTypeOf<Token>().toEqualTypeOf<{
      type:
        | 'keyword'
        | 'identifier'
        | 'quotedIdentifier'
        | 'string'
        | 'number'
        | 'operator'
        | 'punctuation'
        | 'comment'
        | 'whitespace'
        | 'parameter'
        | 'other';
      text: string;
      start: number;
      end: number;
    }>();
    expectTypeOf(sqlTools.splitStatements).toEqualTypeOf<
      (sql: string, dialect: SqlDialect) => StatementRange[]
    >();
    expectTypeOf(sqlTools.statementAt).toEqualTypeOf<
      (sql: string, offset: number, dialect: SqlDialect) => StatementRange | null
    >();
    expectTypeOf(sqlTools.createStatementStream).toEqualTypeOf<
      (dialect: SqlDialect) => { push(chunk: string): StatementRange[]; end(): StatementRange[] }
    >();
    expectTypeOf(sqlTools.classify).toEqualTypeOf<
      (statement: string, dialect: SqlDialect) => Classification
    >();
    expectTypeOf(sqlTools.formatSql).toEqualTypeOf<
      (
        sql: string,
        dialect: SqlDialect,
        options: { keywordCase: 'upper' | 'lower' | 'preserve'; indent: string },
      ) => string
    >();
    expectTypeOf(sqlTools.quoteIdentifier).toEqualTypeOf<(name: string, dialect: SqlDialect) => string>();
    expectTypeOf(sqlTools.tokenize).toEqualTypeOf<(sql: string, dialect: SqlDialect) => Token[]>();
    // WP 5.9, from @suite/sql-editor: the names a statement reads, for the editor's completion and the drivers' plans.
    expectTypeOf<TableSource>().toEqualTypeOf<{
      schema: string | null;
      table: string;
      alias: string | null;
    }>();
    expectTypeOf(sqlTools.resolveSources).toEqualTypeOf<
      (sql: string, dialect: SqlDialect) => TableSource[]
    >();
    expectTypeOf(sqlTools.quoteName).toEqualTypeOf<(name: string, dialect: SqlDialect) => string>();
    expectTypeOf(sqlTools.unquoteIdentifier).toEqualTypeOf<(text: string) => string>();
    expectTypeOf(sqlTools.isClosedIdentifier).toEqualTypeOf<(text: string) => boolean>();
    // WP 5.7: the dialect an engine writes, where no driver is at hand to say.
    expectTypeOf(sqlTools.dialectOfEngine).toEqualTypeOf<(engine: string | null | undefined) => SqlDialect>();
  });
});

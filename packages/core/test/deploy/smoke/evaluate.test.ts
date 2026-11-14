import type { DeploySmokeCheck, SmokeCheckResult } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  cellValue,
  codeCheckResult,
  runState,
  sqlMatched,
  sqlRefusal,
} from '#core/applets/deploy/smoke/evaluate';

// Deploy Phase 4 plan §3.1.2 and review focus 1 (DEPLOY-38): what a smoke check may run, and what its result keeps.
// SQL runs only when it is one read with no lock and no INTO, refused before anything reaches the database; a code
// check's result is a type, a number or a boolean, and an exception's class; nothing keeps text.

const code = (expect: 'noException' | 'truthy'): Extract<DeploySmokeCheck, { kind: 'code' }> => ({
  id: 'queue',
  name: 'Queue config',
  kind: 'code',
  code: "return config('queue.default');",
  expect,
});

describe('SQL a smoke check may run', () => {
  it('is one read, with no lock and no INTO; comments and strings don’t count', () => {
    for (const sql of [
      'select count(*) from users',
      "select count(*) from users where note = 'for update'",
      'select 1 -- for update\n',
      'with recent as (select id from orders) select count(*) from recent',
    ])
      expect(sqlRefusal(sql, 'postgres'), sql).toBe(false);
  });

  it('refuses a write, a call, a lock, an INTO, an unknown statement and a second statement before it is sent', () => {
    for (const [sql, dialect] of [
      ['update users set name = 1 where id = 1', 'postgres'],
      ['call refund(1)', 'postgres'],
      ['select * from users for update', 'postgres'],
      ['select * from users for no key update', 'postgres'],
      ['select * from users for share', 'postgres'],
      ['select * from users lock in share mode', 'mysql'],
      ['select * into backup from users', 'postgres'],
      ["select * from users into outfile '/tmp/u'", 'mysql'],
      ["select nextval('s')", 'postgres'],
      ['select 1; select 2', 'postgres'],
      ['with x as (delete from t returning *) select * from x', 'postgres'],
    ] as const)
      expect(sqlRefusal(sql, dialect), sql).toBe(true);
  });

  // WP 5.3 (§2.18): a T-SQL batch holds statements without semicolons, so the rule counts what classify finds.
  it('counts the statements inside a SQL Server batch', () => {
    expect(sqlRefusal('SELECT COUNT(*) FROM users', 'sqlserver')).toBe(false);
    for (const sql of ['SELECT 1 SELECT 2', 'SELECT 1; SELECT 2', 'SELECT 1 DELETE FROM t'])
      expect(sqlRefusal(sql, 'sqlserver'), sql).toBe(true);
  });
});

describe('a SQL check’s value', () => {
  it('keeps a number, a boolean or a tagged bigint or decimal, and never text, even text that reads as a number', () => {
    expect(cellValue(42)).toBe(42);
    expect(cellValue(true)).toBe(true);
    expect(cellValue({ $t: 'bigint', v: '12' })).toBe(12);
    expect(cellValue({ $t: 'decimal', v: '10.50' })).toBe(10.5);
    // A card number in a text column is text (review of #404): it is never kept.
    expect(cellValue('4111111111111111')).toBeNull();
    expect(cellValue('7')).toBeNull();
    expect(cellValue('alice@example.com')).toBeNull();
    expect(cellValue({ $t: 'bigint', v: '99999999999999999999' })).toBeNull();
    expect(cellValue(null)).toBeNull();
  });

  it('matches rows, no rows, and a comparison of the first cell, text only against the expected text', () => {
    expect(sqlMatched('rows', [[1]])).toBe(true);
    expect(sqlMatched('rows', [])).toBe(false);
    expect(sqlMatched('noRows', [])).toBe(true);
    expect(sqlMatched({ op: 'gt', value: 0 }, [[{ $t: 'bigint', v: '3' }]])).toBe(true);
    expect(sqlMatched({ op: 'lt', value: 2 }, [[5]])).toBe(false);
    // Text that reads as a number still compares as one; it just isn't kept.
    expect(sqlMatched({ op: 'gt', value: 5 }, [['7']])).toBe(true);
    expect(sqlMatched({ op: 'eq', value: 7 }, [['7']])).toBe(true);
    expect(sqlMatched({ op: 'eq', value: 'redis' }, [['redis']])).toBe(true);
    expect(sqlMatched({ op: 'ne', value: 'redis' }, [['sync']])).toBe(true);
    expect(sqlMatched({ op: 'eq', value: true }, [[true]])).toBe(true);
    expect(sqlMatched({ op: 'eq', value: 1 }, [])).toBe(false);
  });
});

describe('a code check’s result', () => {
  it('passes on no exception, or a value PHP reads as true, and keeps no text', () => {
    const passed = codeCheckResult(
      code('noException'),
      {
        kind: 'value',
        valueType: 'string',
        value: null,
        truthy: true,
      },
      12,
    );
    expect(passed).toEqual({
      id: 'queue',
      name: 'Queue config',
      kind: 'code',
      status: 'passed',
      ms: 12,
      reason: null,
      valueType: 'string',
      value: null,
      exception: null,
    });
    expect(
      codeCheckResult(code('truthy'), { kind: 'value', valueType: 'int', value: 0, truthy: false }, 5),
    ).toMatchObject({ status: 'failed', valueType: 'int', value: 0 });
  });

  it('fails on what it threw, by its class; and errors when it couldn’t run read-only', () => {
    expect(
      codeCheckResult(
        code('noException'),
        { kind: 'exception', exception: 'Illuminate\\Database\\QueryException' },
        9,
      ),
    ).toMatchObject({
      status: 'failed',
      reason: 'failed',
      exception: 'Illuminate\\Database\\QueryException',
    });
    expect(
      codeCheckResult(
        code('noException'),
        { kind: 'error', reason: 'readOnlyUnavailable', exception: null },
        3,
      ),
    ).toMatchObject({ status: 'error', reason: 'readOnlyUnavailable', valueType: null });
  });
});

describe('a run’s state', () => {
  const result = (status: SmokeCheckResult['status']): SmokeCheckResult => ({
    id: 'a',
    name: 'A',
    kind: 'sql',
    status,
    ms: 1,
    reason: null,
    rows: null,
    value: null,
    matched: null,
    errorCode: null,
  });
  it('fails when a check failed, errors when one errored, and passes otherwise', () => {
    expect(runState([result('passed'), result('skipped')])).toBe('passed');
    expect(runState([result('passed'), result('error')])).toBe('error');
    expect(runState([result('error'), result('failed')])).toBe('failed');
  });
});

import { describe, expect, it } from 'vitest';

import { classify, startupProblems } from '../src';

// WP 5.5 PR 2 (plan §2.10, Review Focus 3): ClickHouse's classification. test/corpus/clickhouse/classify.cases.sql holds
// one case per row of the plan's table; here are the mutations an ALTER can hide among other actions, the outside
// calls, and the startup rule.

const kind = (sql: string) => {
  const { kind, reasons } = classify(sql, 'clickhouse');
  return { kind, reasons };
};

describe('clickhouse classification', () => {
  it('reads a mutation inside an ALTER as a write, with the reasons of its WHERE', () => {
    expect(kind('ALTER TABLE t UPDATE x = 1 WHERE 1')).toEqual({ kind: 'write', reasons: ['missingWhere'] });
    expect(kind('ALTER TABLE t DELETE WHERE true')).toEqual({
      kind: 'write',
      reasons: ['missingWhere', 'deleteAll'],
    });
    // A structure change too: ddl, the riskier kind.
    expect(kind('ALTER TABLE t ADD COLUMN c UInt8, DELETE WHERE id = 1')).toEqual({
      kind: 'ddl',
      reasons: [],
    });
    expect(kind('ALTER TABLE t ADD COLUMN c UInt8, DELETE WHERE 1')).toEqual({
      kind: 'ddl',
      reasons: ['missingWhere', 'deleteAll'],
    });
  });

  it('ends a mutation’s WHERE at the next action or SETTINGS', () => {
    expect(kind('ALTER TABLE t UPDATE a = 1 WHERE true, DELETE WHERE id = 1').reasons).toEqual([
      'missingWhere',
    ]);
    expect(kind('ALTER TABLE t DELETE WHERE id = 1, UPDATE a = 1 WHERE id = 2').reasons).toEqual([]);
    expect(kind('ALTER TABLE t UPDATE a = 1 WHERE 1 SETTINGS mutations_sync = 2').reasons).toEqual([
      'missingWhere',
    ]);
    // A mutation without WHERE (a syntax error on the server) fails closed.
    expect(kind('ALTER TABLE t DELETE').reasons).toEqual(['missingWhere', 'deleteAll']);
  });

  it('fails closed on an ALTER whose target or actions it can’t read', () => {
    expect(kind('ALTER TABLE `my db`.`t` ON CLUSTER `c` DELETE WHERE id = 1')).toEqual({
      kind: 'write',
      reasons: [],
    });
    expect(kind('ALTER TABLE t UPDATE a = 1 WHERE id = 1, MODIFY COLUMN b String').kind).toBe('ddl');
    expect(kind('ALTER TABLE ON CLUSTER DELETE WHERE id = 1').kind).toBe('ddl');
    expect(kind('ALTER USER u DELETE WHERE id = 1').kind).toBe('ddl');
  });

  it('reads an engine after ENGINE = as a call, with or without parentheses', () => {
    for (const sql of [
      "CREATE TABLE k (a String) ENGINE = Kafka SETTINGS kafka_broker_list = 'h:9092'",
      "CREATE TABLE t (a UInt8) ENGINE = S3('https://b/x', 'CSV')",
      'CREATE TABLE t (a UInt8) ENGINE=RabbitMQ',
    ])
      expect(kind(sql).kind, sql).toBe('unknown');
    expect(kind('CREATE TABLE t (a UInt8) ENGINE = MergeTree ORDER BY a').kind).toBe('ddl');
  });

  it('classifies a call through an escaped quoted name as unknown', () => {
    // ClickHouse reads `\l` in a name as `l`, and `\x75` as `u`: the name could spell any function.
    expect(kind("SELECT * FROM `ur\\l`('x')").kind).toBe('unknown');
    expect(kind("SELECT * FROM `\\x75rl`('x')").kind).toBe('unknown');
    expect(kind('SELECT `a\\`b` FROM t').kind).toBe('read');
  });

  it('sets disablesReadOnly only for readonly set to something other than 1 or 2', () => {
    for (const sql of [
      'SET readonly = 0',
      "SET readonly = 'x'",
      'SET readonly = true',
      'SET readonly',
      'SET readonly = 2 - 2',
    ])
      expect(kind(sql).reasons, sql).toEqual(['disablesReadOnly']);
    for (const sql of [
      'SET readonly = 1',
      'SET readonly = 2',
      "SET readonly = '2'",
      'SET readonly = 2, max_threads = 1',
      'SELECT 1 SETTINGS readonly = 1 FORMAT JSON',
      'SELECT * FROM (SELECT 1 SETTINGS readonly = 2)',
    ])
      expect(kind(sql).reasons, sql).toEqual([]);
    expect(kind('SELECT 1 SETTINGS max_threads = 2, readonly = 0').reasons).toEqual(['disablesReadOnly']);
    expect(kind('SELECT * FROM (SELECT 1 SETTINGS readonly = 0)').reasons).toEqual(['disablesReadOnly']);
  });

  it('reads ALTER actions in parentheses, but not hostile nesting', () => {
    const nested = (n: number) => `ALTER TABLE t ${'('.repeat(n)}DELETE WHERE 1${')'.repeat(n)}`;
    expect(kind(nested(32))).toEqual({ kind: 'write', reasons: ['missingWhere', 'deleteAll'] });
    expect(kind(nested(33)).kind).toBe('unknown');
    expect(kind(nested(16_000)).kind).toBe('unknown');
    // An unclosed pair is left as it is (a syntax error on the server).
    expect(kind('ALTER TABLE t (DELETE WHERE 1').kind).toBe('ddl');
  });

  it('classifies each statement PARALLEL WITH joins, and checks each in startup SQL', () => {
    expect(kind('SELECT 1 PARALLEL WITH ALTER TABLE t DELETE WHERE 1')).toEqual({
      kind: 'write',
      reasons: ['missingWhere', 'deleteAll'],
    });
    expect(startupProblems('SET max_threads = 1 PARALLEL WITH USE db', 'clickhouse')).toEqual([
      { statement: 1, reason: 'switchesDatabase', kind: 'session' },
    ]);
  });

  it('splits at \\G before classifying', () => {
    expect(kind('SELECT 1\\G DELETE FROM t').kind).toBe('write');
  });
});

describe('startup SQL on clickhouse', () => {
  it('allows SET, and reads, as on every engine', () => {
    for (const sql of ['SET max_threads = 4', 'SET max_threads = 4, max_memory_usage = 1000000', 'SELECT 1'])
      expect(startupProblems(sql, 'clickhouse'), sql).toEqual([]);
  });

  it('refuses USE, setting readonly, and writes', () => {
    expect(startupProblems('USE x', 'clickhouse')).toEqual([
      { statement: 1, reason: 'switchesDatabase', kind: 'session' },
    ]);
    expect(startupProblems('SET readonly = 0', 'clickhouse')).toEqual([
      { statement: 1, reason: 'disablesReadOnly', kind: 'session' },
    ]);
    // The driver keeps readonly itself, so startup SQL sets it to no level.
    for (const sql of ['SET readonly = 2', 'SET max_threads = 1, `readonly` = 1'])
      expect(startupProblems(sql, 'clickhouse'), sql).toEqual([
        { statement: 1, reason: 'notAllowed', kind: 'session' },
      ]);
    expect(startupProblems('INSERT INTO t VALUES (1)', 'clickhouse')).toEqual([
      { statement: 1, reason: 'notAllowed', kind: 'write' },
    ]);
    expect(startupProblems("SELECT * FROM url('http://x', CSV)", 'clickhouse')).toEqual([
      { statement: 1, reason: 'notAllowed', kind: 'unknown' },
    ]);
  });
});

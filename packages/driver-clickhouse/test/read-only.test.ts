import { describe, expect, it } from 'vitest';

import { assertReadOnlyAllowed } from '../src/read-only';
import { fakeClickhouse } from './support/fake-clickhouse';
import { collect, connected } from './sessions';

// Plan §2.11 (Review Focus 3): a read-only session's two layers. Before sending, only reads and session settings that
// keep read-only on, without calls that reach outside the server; on the server, readonly = 2 on every request.

const REFUSED = [
  'INSERT INTO t VALUES (1)',
  'DELETE FROM t WHERE a = 1',
  'UPDATE t SET a = 1 WHERE b = 2',
  'ALTER TABLE t UPDATE x = 1 WHERE 1',
  'ALTER TABLE t ADD COLUMN c UInt8, DELETE WHERE id = 1',
  'ALTER TABLE t DELETE WHERE true',
  'ALTER TABLE t DROP PARTITION 202610',
  'CREATE TABLE t (a UInt8) ENGINE = Memory',
  "CREATE TABLE k (a String) ENGINE = Kafka SETTINGS kafka_broker_list = 'h:9092'",
  'DROP TABLE t',
  'TRUNCATE TABLE t',
  'DETACH TABLE t',
  'SYSTEM DROP DNS CACHE',
  'KILL QUERY WHERE 1',
  'OPTIMIZE TABLE t FINAL',
  "BACKUP TABLE t TO Disk('b', 'x')",
  "SELECT * FROM url('http://x', CSV)",
  "INSERT INTO FUNCTION s3('x') SELECT 1",
  "SELECT 1 INTO OUTFILE 'x'",
  'SET readonly = 0',
  'SELECT 1 SETTINGS readonly = 0',
];

describe('assertReadOnlyAllowed', () => {
  it('refuses every write, DDL and unknown statement', () => {
    for (const sql of REFUSED)
      expect(() => assertReadOnlyAllowed(sql, new Set()), sql).toThrow(
        expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
      );
  });

  it('lets reads and session settings through', () => {
    for (const sql of [
      'SELECT 1',
      'SHOW TABLES',
      'EXPLAIN DELETE FROM t WHERE 1',
      'SET max_threads = 2',
      'DESCRIBE t',
      'USE db',
    ])
      expect(() => assertReadOnlyAllowed(sql, new Set()), sql).not.toThrow();
  });

  it('refuses a call of a table function the server marks allow_readonly = 0, which the static list misses', () => {
    const outside = new Set(['newoutsidefunction']);
    expect(() =>
      assertReadOnlyAllowed("SELECT * FROM newOutsideFunction('c', 'x')", new Set()),
    ).not.toThrow();
    expect(() => assertReadOnlyAllowed("SELECT * FROM newOutsideFunction('c', 'x')", outside)).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
    );
    expect(() => assertReadOnlyAllowed('SELECT * FROM `newOutsideFunction`(1)', outside)).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
    );
    expect(() => assertReadOnlyAllowed("SELECT * FROM icebergS3Cluster('c', 'x')", new Set())).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
    );
    expect(() => assertReadOnlyAllowed('SELECT newOutsideFunction FROM t', outside)).not.toThrow();
  });
});

describe('a read-only session', () => {
  it('sends nothing for a refused statement (Review Focus 3)', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake, { readOnly: true });
    for (const sql of REFUSED)
      await expect(session.execute(sql, collect()), sql).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
    expect(fake.calls).toHaveLength(0);
  });

  it('refuses, before sending, a call of any function the server listed at connect, and the static list’s (change 4)', async () => {
    const fake = fakeClickhouse({ outside: ['url', 'newOutsideFunction'] });
    const session = await connected(fake, { readOnly: true });
    expect(session.state.outsideFunctions.has('newoutsidefunction')).toBe(true);
    for (const sql of [
      "SELECT * FROM newOutsideFunction('x')",
      "SELECT * FROM NEWOUTSIDEFUNCTION('x')",
      "SELECT * FROM deltaLakeLocal('x')",
      "SELECT * FROM s3Cluster('c', 'x')",
      "SELECT 1 FROM numbers(1) WHERE 1 IN (SELECT * FROM newOutsideFunction('x'))",
    ])
      await expect(session.execute(sql, collect()), sql).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
    expect(fake.calls).toHaveLength(0);
    await session.execute('SELECT * FROM numbers(10)', collect());
    expect(fake.calls).toHaveLength(1);
  });

  it('sends readonly = 2 with every request', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake, { readOnly: true });
    await session.execute('SELECT 1', collect());
    await session.execute('SET max_threads = 2', collect());
    await session.execute('USE db', collect());
    await session.run('SELECT 1');
    expect(fake.calls.length).toBe(4);
    for (const call of fake.calls) expect(call.settings.readonly).toBe('2');
  });

  it('becomes read-only with the core’s SET readonly = 2, and writable again only by reconnecting', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    await session.execute('SET readonly = 2', collect());
    await expect(session.execute('INSERT INTO t VALUES (1)', collect())).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    await expect(session.execute('SET readonly = 0', collect())).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    expect(fake.calls).toHaveLength(0);
  });
});

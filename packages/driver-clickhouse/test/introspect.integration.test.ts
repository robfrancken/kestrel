import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { collect } from './sessions';
import { closeAll, connect, dropScratch, scratchDatabase } from './servers';

// WP 5.5 Task 4.2 against ClickHouse 26.8 (the dev run): introspection of what the conformance fixture doesn't hold,
// and SHOW CREATE's masking of a secret in an engine's arguments.

let db = '';
beforeAll(async () => {
  db = await scratchDatabase('clickhouse_introspect');
});
afterAll(async () => {
  await closeAll();
  await dropScratch(db);
});

describe('introspection: ClickHouse 26.8', () => {
  it('reads computed columns, a skipping index, a check and the keys', async () => {
    const session = await connect({ database: db });
    await session.execute(
      'CREATE TABLE t (id Int32, d Date, total Decimal(10, 2), x2 Decimal(10, 2) MATERIALIZED total * 2, ' +
        "label String ALIAS concat('#', toString(id)), INDEX ix (id, d) TYPE minmax GRANULARITY 1, " +
        'CONSTRAINT positive CHECK total >= 0) ENGINE = MergeTree PARTITION BY toYYYYMM(d) ORDER BY (id, d)',
      collect(),
    );
    const t = await session.introspector.table({
      connectionId: '',
      database: db,
      schema: null,
      name: 't',
      kind: 'table',
    });
    expect(t.primaryKey).toEqual(['id', 'd']);
    expect(t.columns.find((c) => c.name === 'x2')?.generated).toEqual({
      expression: 'total * 2',
      stored: true,
    });
    expect(t.columns.find((c) => c.name === 'label')?.generated?.stored).toBe(false);
    expect(t.indexes[0]?.columns.map((c) => c.name)).toEqual(['id', 'd']);
    expect(t.checks).toEqual([{ name: 'positive', expression: 'total >= 0' }]);
    expect(t.info['Partition key']).toBe('toYYYYMM(d)');
  });

  it('keeps SHOW CREATE’s masking of a secret in engine arguments', async () => {
    const session = await connect({ database: db });
    await session.execute(
      "CREATE TABLE s3t (a String) ENGINE = S3('https://bucket.example.test/x.csv', 'AKIAEXAMPLE', 'secret-key-81f2', 'CSV')",
      collect(),
    );
    const ddl = await session.introspector.ddl({
      connectionId: '',
      database: db,
      schema: null,
      name: 's3t',
      kind: 'table',
    });
    expect(ddl).not.toContain('secret-key-81f2');
    expect(ddl).toContain('[HIDDEN]');
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closeAll, connect, dropScratch, scratchDatabase } from './servers';
import { collect } from './sessions';

// WP 5.5 Task 4.2 against ClickHouse 26.8 (the dev run): 10,000 tables within spec 04 §6's budget, as driver-postgres'
// large-schema test: objects() and tables() each in a fixed number of statements, completion under its cap.

const TABLES = 10_000;
let db = '';
beforeAll(async () => {
  db = await scratchDatabase('clickhouse_large');
  const session = await connect({ database: db });
  for (let i = 0; i < TABLES; i++)
    await session.execute(`CREATE TABLE t_${i} (id UInt32, name String) ENGINE = Log`, collect());
}, 600_000);
afterAll(async () => {
  await closeAll();
  await dropScratch(db);
});

describe('a database with 10,000 tables: ClickHouse 26.8', () => {
  it('lists them within the budget', async () => {
    const session = await connect({ database: db });
    const started = Date.now();
    let statements = 0;
    const nodes = await session.introspector.objects({ database: db, schema: null }, ['table'], {
      onStatement: () => statements++,
    });
    expect(nodes).toHaveLength(TABLES);
    expect(statements).toBe(1);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('reads every structure in three statements, and completion in one', async () => {
    const session = await connect({ database: db });
    let statements = 0;
    const tables = await session.introspector.tables?.(
      { database: db, schema: null },
      { onStatement: () => statements++ },
    );
    expect(tables).toHaveLength(TABLES);
    expect(statements).toBe(3);
    const completion = await session.introspector.completion({ database: db, schema: null });
    expect(completion.tables).toHaveLength(TABLES);
    expect(completion.truncated).toBe(false);
  }, 60_000);
});

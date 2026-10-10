import { afterEach, describe, expect, it } from 'vitest';

import { column, createItems, liveDatabase, server } from './live';

// structure.* against real servers: MySQL applies DDL statement by statement and reports how far a failure got;
// Postgres runs it in one transaction and rolls back.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe('structure on MySQL 8.0 (no transactional DDL)', () => {
  it('a failure part-way reports executedStatements and leaves the cache showing what was applied', async () => {
    const target = server('mysql80');
    const live = await liveDatabase(target);
    cleanups.push(live.cleanup);
    const ref = await createItems(live, target.engine);
    await live.internals.schema.table(ref);
    const op = {
      kind: 'alterTable' as const,
      ref,
      changes: [
        { kind: 'addColumn' as const, column: column('note', 'varchar(20)') },
        // Uses the column the first clause adds, so it is a second statement; `label` exists, so it fails.
        { kind: 'renameColumn' as const, name: 'note', newName: 'label' },
      ],
    };
    const preview = await live.internals.structure.preview('db', live.database, op);
    expect(preview.transactional).toBe(false);
    expect(preview.statements.length).toBeGreaterThanOrEqual(2);
    await expect(live.internals.structure.apply('db', live.database, op)).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      data: { executedStatements: 1 },
    });
    const structure = await live.internals.schema.table(ref);
    expect(structure.columns.map((c) => c.name)).toEqual(['id', 'label', 'note']);
    expect(live.events.of('schema.invalidated').length).toBeGreaterThan(0);
  });
});

describe('structure on Postgres 14 (transactional DDL)', () => {
  it('a failure rolls back every statement', async () => {
    const target = server('pg14');
    const live = await liveDatabase(target);
    cleanups.push(live.cleanup);
    const ref = await createItems(live, target.engine);
    const op = {
      kind: 'alterTable' as const,
      ref,
      changes: [
        { kind: 'addColumn' as const, column: column('note', 'text') },
        { kind: 'addColumn' as const, column: column('label', 'text') },
      ],
    };
    await expect(live.internals.structure.preview('db', live.database, op)).resolves.toMatchObject({
      transactional: true,
    });
    await expect(live.internals.structure.apply('db', live.database, op)).rejects.toMatchObject({
      data: { executedStatements: 0 },
    });
    const structure = await live.internals.schema.table(ref);
    expect(structure.columns.map((c) => c.name)).toEqual(['id', 'label']);
  });
});

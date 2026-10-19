import type { FilterGroup, ObjectRef } from '@suite/contracts';
import { createFakeDialect, fakeSql } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { windowA } from '../runtime/fakes';
import { column, ddl, peopleTable, setupData, tableDef } from '../schema/setup';

// table.* (spec 01 §4.4, 02 §5.12): pages, counts, SQL and key resolution on the `browse` session.

const ref = (name: string, kind: ObjectRef['kind'] = 'table'): ObjectRef => ({
  connectionId: 'conn-1',
  database: null,
  schema: 'public',
  name,
  kind,
});

const items = ref('items');
const dialect = createFakeDialect();

const nameIs = (value: string): FilterGroup => ({
  type: 'group',
  id: 'g',
  enabled: true,
  op: 'and',
  items: [{ type: 'condition', id: 'c', enabled: true, column: 'label', operator: 'eq', value }],
});

async function seeded(options: Parameters<typeof setupData>[0] = {}) {
  const setup = await setupData(options);
  await setup.behindTheBack(fakeSql.generate({ schema: 'public', name: 'items' }, 12_000));
  return setup;
}

const pageParams = {
  ref: items,
  filters: null,
  sort: [],
  offset: 0,
  limit: 100,
};

describe('table.page', () => {
  it('builds the SQL with the dialect, runs it on browse with origin app and stores the page as a result', async () => {
    const setup = await seeded();
    const params = {
      ...pageParams,
      filters: nameIs('row 7'),
      sort: [{ column: 'id', direction: 'desc' as const }],
      columns: ['label', 'id'],
    };
    const page = await setup.internals.table.page(params, windowA);
    const expected = dialect.select({ ...params, columns: ['label', 'id'] });
    expect(page.sql).toBe(expected);
    expect(page.rows).toEqual([['row 7', 7]]);
    expect(page.result).toMatchObject({ runId: null, statementIndex: null, rowCount: 1, complete: true });
    expect(page.result.columns.map((c) => c.name)).toEqual(['label', 'id']);
    expect(setup.consoleEntries({ sql: expected })).toMatchObject([
      { sessionKey: 'browse', origin: 'app', status: 'ok', rowCount: 1 },
    ]);
    expect(setup.runtime.results.rows(page.result.resultId, 0, 10)).toEqual([['row 7', 7]]);
    // Copied and exported SQL is written for the engine the rows came from (ROB-107), recorded with them (ROB-112).
    expect(setup.runtime.results.sourceOf(page.result.resultId)).toEqual({
      connectionId: 'conn-1',
      engine: 'fake',
      savedAt: '2026-10-01T00:00:00.000Z',
    });
  });

  it('honours offset and limit, and returns the first window of at most 5,000 rows', async () => {
    const setup = await seeded();
    const page = await setup.internals.table.page({ ...pageParams, offset: 10, limit: 6000 }, windowA);
    expect(page.result.rowCount).toBe(6000);
    expect(page.rows).toHaveLength(5000);
    expect(page.rows[0]).toEqual([11, 'row 11']);
    expect(setup.runtime.results.rows(page.result.resultId, 5999, 1)).toEqual([[6010, 'row 6010']]);
  });

  it('treats an empty column list as every column', async () => {
    const setup = await seeded();
    const page = await setup.internals.table.page({ ...pageParams, limit: 1, columns: [] }, windowA);
    expect(page.result.columns.map((c) => c.name)).toEqual(['id', 'label']);
  });

  it('marks the result editable with the key columns of a keyed table', async () => {
    const setup = await seeded();
    const page = await setup.internals.table.page(pageParams, windowA);
    expect(page.result.editable).toEqual({ table: items, keyColumns: ['id'] });
    expect(page.result.notEditableReason).toBeNull();
    expect(setup.runtime.results.info(page.result.resultId).editable).toEqual({
      table: items,
      keyColumns: ['id'],
    });
  });

  it('leaves a table without a key, and a view, read-only', async () => {
    const setup = await seeded();
    await setup.behindTheBack(
      ...ddl({ kind: 'createTable', table: tableDef('loose', [column('a')]) }),
      fakeSql.createView({ schema: 'public', name: 'v_items' }, { schema: 'public', name: 'items' }),
    );
    const loose = await setup.internals.table.page({ ...pageParams, ref: ref('loose') }, windowA);
    expect(loose.result).toMatchObject({ editable: null, notEditableReason: 'noKeyColumns' });
    const view = await setup.internals.table.page({ ...pageParams, ref: ref('v_items', 'view') }, windowA);
    expect(view.result).toMatchObject({ editable: null, notEditableReason: 'readOnly' });
  });

  it('works on a read-only connection: browsing is a read', async () => {
    const setup = await seeded();
    const config = setup.store.connections.get('conn-1');
    if (!config) throw new Error('missing config');
    setup.store.connections.save({ ...config, safeMode: 'readOnly' });
    expect(setup.runtime.safety.effectiveLevel('conn-1').level).toBe('readOnly');
    await expect(setup.internals.table.page(pageParams, windowA)).resolves.toMatchObject({
      result: { rowCount: 100 },
    });
  });

  it('rejects the driver error for a missing table, and NOT_FOUND when the connection is closed', async () => {
    const setup = await seeded();
    await expect(
      setup.internals.table.page({ ...pageParams, ref: ref('missing') }, windowA),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    await setup.runtime.connections.close('conn-1', windowA);
    await expect(setup.internals.table.page(pageParams, windowA)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('table.sql', () => {
  it('returns the page SQL without running it', async () => {
    const setup = await seeded();
    const before = setup.consoleEntries().length;
    const params = {
      ...pageParams,
      filters: nameIs('x'),
      sort: [{ column: 'label', direction: 'asc' as const }],
    };
    await expect(setup.internals.table.sql(params)).resolves.toBe(
      dialect.select({ ...params, columns: null }),
    );
    expect(setup.consoleEntries()).toHaveLength(before);
  });
});

describe('table.count', () => {
  it('estimates through the introspector', async () => {
    const setup = await seeded();
    await expect(
      setup.internals.table.count({ ref: items, filters: null, mode: 'estimate' }),
    ).resolves.toEqual({ count: 12_000, exact: false });
    expect(setup.consoleEntries({ sessionKey: 'meta', origin: 'app' }).at(-1)?.sql).toMatch(/estimate/i);
  });

  it('counts exactly with the dialect, filters included, on browse', async () => {
    const setup = await seeded();
    await expect(
      setup.internals.table.count({ ref: items, filters: nameIs('row 3'), mode: 'exact' }),
    ).resolves.toEqual({ count: 1, exact: true });
    expect(
      setup.consoleEntries({ sql: dialect.count({ ref: items, filters: nameIs('row 3') }) }),
    ).toMatchObject([{ sessionKey: 'browse', origin: 'app' }]);
  });

  it('an exact count is cancelled through the request signal', async () => {
    const setup = await seeded();
    setup.fake.server.options.latencyMs = 300;
    const controller = new AbortController();
    const counting = setup.internals.table.count(
      { ref: items, filters: null, mode: 'exact' },
      controller.signal,
    );
    setTimeout(() => controller.abort(), 20);
    await expect(counting).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

describe('table.key', () => {
  it('returns the primary key', async () => {
    const setup = await seeded();
    await expect(setup.internals.table.key(items)).resolves.toEqual({ keyColumns: ['id'], reason: null });
  });

  it('falls back to the first unique key whose columns are all NOT NULL', async () => {
    const setup = await seeded();
    await setup.behindTheBack(
      ...ddl({
        kind: 'createTable',
        table: tableDef(
          'accounts',
          [
            column('nick'),
            column('tenant', 'text', { nullable: false }),
            column('email', 'text', { nullable: false }),
          ],
          {
            uniques: [
              { name: 'accounts_nick', columns: ['nick'] },
              { name: 'accounts_tenant_email', columns: ['tenant', 'email'] },
            ],
          },
        ),
      }),
    );
    await expect(setup.internals.table.key(ref('accounts'))).resolves.toEqual({
      keyColumns: ['tenant', 'email'],
      reason: null,
    });
  });

  it('uses a unique index when there is no unique constraint', async () => {
    const setup = await seeded();
    await setup.behindTheBack(
      ...ddl({
        kind: 'createTable',
        table: tableDef('codes', [column('code', 'text', { nullable: false })], {
          indexes: [{ name: 'codes_code', columns: [{ name: 'code' }], unique: true }],
        }),
      }),
    );
    await expect(setup.internals.table.key(ref('codes'))).resolves.toEqual({
      keyColumns: ['code'],
      reason: null,
    });
  });

  it('reports noKey for a table without a usable key, and for a view', async () => {
    const setup = await seeded();
    await setup.behindTheBack(
      ...ddl({
        kind: 'createTable',
        table: tableDef('loose', [column('a')], { uniques: [{ name: 'loose_a', columns: ['a'] }] }),
      }),
      fakeSql.createView({ schema: 'public', name: 'v_items' }, { schema: 'public', name: 'items' }),
    );
    await expect(setup.internals.table.key(ref('loose'))).resolves.toEqual({
      keyColumns: null,
      reason: 'noKey',
    });
    await expect(setup.internals.table.key(ref('v_items', 'view'))).resolves.toEqual({
      keyColumns: null,
      reason: 'noKey',
    });
  });

  it('a structure change from the editor is seen by the next key lookup', async () => {
    const setup = await seeded();
    await setup.behindTheBack(...ddl({ kind: 'createTable', table: peopleTable({ primaryKey: null }) }));
    await expect(setup.internals.table.key(ref('people'))).resolves.toMatchObject({ reason: 'noKey' });
    const [setKey = ''] = ddl({
      kind: 'alterTable',
      ref: ref('people'),
      changes: [{ kind: 'setPrimaryKey', columns: ['id'] }],
    });
    await setup.runToEnd(setKey);
    await expect(setup.internals.table.key(ref('people'))).resolves.toEqual({
      keyColumns: ['id'],
      reason: null,
    });
  });
});

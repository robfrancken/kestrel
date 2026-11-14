import { CellKindSchema, type ColumnDefinition, type ObjectRef } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SHOP_TABLES } from '../src/fixtures/shop';
import { ids, open, record, setup } from './helpers';

let core: CoreClient;
let close: () => void;
beforeEach(async () => {
  ({ core, close } = setup());
  await open(core, ids.prodEu);
  await open(core, ids.localSqlite);
});
afterEach(() => close());

const pg = (name: string, extra: Partial<ObjectRef> = {}): ObjectRef => ({
  connectionId: ids.prodEu,
  database: 'shop',
  schema: 'public',
  name,
  kind: 'table',
  ...extra,
});
const lite = (name: string): ObjectRef => ({
  connectionId: ids.localSqlite,
  database: 'main',
  schema: null,
  name,
  kind: 'table',
});

describe('the shop fixture', () => {
  it('has about 30 tables covering every CellKind', () => {
    expect(SHOP_TABLES.length).toBeGreaterThanOrEqual(28);
    const kinds = new Set(SHOP_TABLES.flatMap((t) => t.columns.map((c) => c.kind)));
    expect([...kinds].sort()).toEqual([...CellKindSchema.options].sort());
  });

  it('lists tables, views, a materialized view, routines, a trigger, a sequence and enum types on Postgres', async () => {
    const nodes = await core.schema.objects({ connectionId: ids.prodEu, database: 'shop', schema: 'public' });
    const kinds = new Set(nodes.map((n) => n.ref.kind));
    for (const kind of [
      'table',
      'view',
      'materializedView',
      'function',
      'procedure',
      'trigger',
      'sequence',
      'type',
    ] as const)
      expect(kinds.has(kind), kind).toBe(true);
    expect(nodes.find((n) => n.ref.kind === 'trigger')).toMatchObject({
      ref: { name: 'orders_set_updated_at' },
      parentName: 'orders',
    });
  });

  it('describes foreign keys both ways', async () => {
    const orders = await core.schema.table({ ref: pg('orders') });
    expect(orders.foreignKeys).toContainEqual(
      expect.objectContaining({
        columns: ['customer_id'],
        referencedTable: 'customers',
        onDelete: 'cascade',
      }),
    );
    const customers = await core.schema.table({ ref: pg('customers') });
    expect(customers.referencedBy).toContainEqual(
      expect.objectContaining({ table: 'orders', columns: ['customer_id'] }),
    );
  });

  it('generates the same rows every time', async () => {
    const other = setup();
    await open(other.core, ids.prodEu);
    const page = (c: CoreClient) =>
      c.table.page({ ref: pg('orders'), filters: null, sort: [], offset: 0, limit: 20 });
    expect((await page(other.core)).rows).toEqual((await page(core)).rows);
    other.close();
  });
});

// WP 5.5 PR 6 (plan §2.17): an engine that edits rows later (ClickHouse) shows the grid read-only, as the core does.
describe('an engine without row edits', () => {
  it('gives table pages and query results asyncMutations, and refuses row edits', async () => {
    const mocked = setup();
    try {
      await open(mocked.core, ids.prodEu);
      const info = mocked.mock.state.ready(ids.prodEu).info!;
      info.capabilities = { ...info.capabilities, rowEdits: false };
      const ref = pg('customers');
      const page = await mocked.core.table.page({ ref, filters: null, sort: [], offset: 0, limit: 1 });
      expect(page.result).toMatchObject({ editable: null, notEditableReason: 'asyncMutations' });
      await expect(
        mocked.core.edits.preview({ ref, changes: [{ op: 'delete', key: { id: 1 } }] }),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    } finally {
      mocked.close();
    }
  });
});

describe('table pages', () => {
  it('filters, sorts and pages, and returns the SQL it would run', async () => {
    const filters = {
      type: 'group' as const,
      id: 'g',
      enabled: true,
      op: 'and' as const,
      items: [
        {
          type: 'condition' as const,
          id: 'c',
          enabled: true,
          column: 'country_code',
          operator: 'eq' as const,
          value: 'NZ',
        },
      ],
    };
    const page = await core.table.page({
      ref: pg('customers'),
      filters,
      sort: [{ column: 'id', direction: 'desc' }],
      offset: 0,
      limit: 5,
    });
    expect(page.sql).toBe(
      `SELECT * FROM "public"."customers" WHERE "country_code" = 'NZ' ORDER BY "id" DESC LIMIT 5 OFFSET 0`,
    );
    const country = page.result.columns.findIndex((c) => c.name === 'country_code');
    expect(page.rows.every((r) => r[country] === 'NZ')).toBe(true);
    const ids_ = page.rows.map((r) => r[0] as number);
    expect(ids_).toEqual([...ids_].sort((a, b) => b - a));
    expect(page.result).toMatchObject({ complete: true, editable: { keyColumns: ['id'] } });
    const { count } = await core.table.count({ ref: pg('customers'), filters, mode: 'exact' });
    expect(count).toBeGreaterThanOrEqual(page.rows.length);
  });

  it('shows values over 256 KB as large in windows and in full from results.cell', async () => {
    const page = await core.table.page({
      ref: pg('products'),
      filters: null,
      sort: [],
      offset: 0,
      limit: 1,
      columns: ['id', 'description'],
    });
    expect(page.rows[0]?.[1]).toMatchObject({ $t: 'large', kind: 'text' });
    const { value } = await core.results.cell({ resultId: page.result.resultId, row: 0, column: 1 });
    expect(typeof value === 'string' && value.length > 256 * 1024).toBe(true);
  });

  it('returns full binary values as bytes from results.cell', async () => {
    const page = await core.table.page({
      ref: pg('product_images'),
      filters: null,
      sort: [],
      offset: 0,
      limit: 1,
      columns: ['thumbnail'],
    });
    expect(page.rows[0]?.[0]).toMatchObject({ $t: 'binary', size: 2048 });
    const { value } = await core.results.cell({ resultId: page.result.resultId, row: 0, column: 0 });
    expect(value).toMatchObject({ $t: 'bytes' });
    expect(atob((value as { base64: string }).base64)).toHaveLength(2048);
  });

  it('reports no key for event_log', async () => {
    expect(await core.table.key({ ref: pg('event_log') })).toEqual({ keyColumns: null, reason: 'noKey' });
    expect((await core.table.key({ ref: pg('inventory') })).keyColumns).toEqual([
      'product_id',
      'warehouse_id',
    ]);
  });
});

describe('edits', () => {
  it('previews exact SQL and commits it to the in-memory table', async () => {
    const changes = [
      { op: 'update' as const, key: { id: 1 }, set: { name: "O'Brien Ltd" } },
      { op: 'insert' as const, values: { name: 'New', slug: 'new', parent_id: null } },
      { op: 'delete' as const, key: { id: 2 } },
    ];
    const preview = await core.edits.preview({ ref: lite('categories'), changes });
    expect(preview).toEqual({
      statements: [
        `UPDATE "categories" SET "name" = 'O''Brien Ltd' WHERE "id" = 1 RETURNING *`,
        `INSERT INTO "categories" ("parent_id", "name", "slug") VALUES (NULL, 'New', 'new') RETURNING *`,
        `DELETE FROM "categories" WHERE "id" = 2`,
      ],
      confirmation: null,
    });
    const commit = await core.edits.commit({ ref: lite('categories'), changes });
    expect(commit).toMatchObject({
      status: 'applied',
      results: [
        { rowsAffected: 1, row: { name: "O'Brien Ltd" } },
        { rowsAffected: 1, row: { id: 25 } },
        { rowsAffected: 1, row: null },
      ],
    });
    const page = await core.table.page({
      ref: lite('categories'),
      filters: null,
      sort: [],
      offset: 0,
      limit: 100,
    });
    expect(page.rows.map((r) => r[0])).not.toContain(2);
    expect(page.rows.find((r) => r[0] === 1)?.[2]).toBe("O'Brien Ltd");
  });

  it('returns the committed rows windowed as table pages show them, so large values stay previews', async () => {
    const ref = pg('products');
    const page = await core.table.page({ ref, filters: null, sort: [], offset: 0, limit: 1 });
    const columns = page.result.columns.map((c) => c.name);
    const before = Object.fromEntries(columns.map((name, i) => [name, page.rows[0]?.[i] ?? null]));
    expect(before.description).toMatchObject({ $t: 'large', kind: 'text' });
    const changes = [{ op: 'update' as const, key: { id: before.id ?? null }, set: { name: 'Renamed' } }];
    const { confirmation } = await core.edits.preview({ ref, changes });
    const commit = await core.edits.commit({
      ref,
      changes,
      ...(confirmation ? { confirmationToken: confirmation.token } : {}),
    });
    expect(commit).toEqual({
      status: 'applied',
      results: [{ index: 0, rowsAffected: 1, row: { ...before, name: 'Renamed' } }],
    });
  });

  it('needs the preview token on production, and refuses tables without a key', async () => {
    const changes = [{ op: 'update' as const, key: { id: 1 }, set: { full_name: 'x' } }];
    const preview = await core.edits.preview({ ref: pg('customers'), changes });
    expect(preview.confirmation).toMatchObject({ level: 'confirmWrites', requireTypedName: false });
    expect(await core.edits.commit({ ref: pg('customers'), changes })).toMatchObject({
      status: 'needsConfirmation',
    });
    await expect(core.edits.preview({ ref: pg('event_log'), changes: [] })).rejects.toMatchObject({
      code: 'NOT_EDITABLE',
    });
  });

  it('rolls back the whole commit when one change fails', async () => {
    await expect(
      core.edits.commit({
        ref: lite('countries'),
        changes: [
          { op: 'update', key: { code: 'NZ' }, set: { name: 'Aotearoa' } },
          { op: 'insert', values: { code: 'NZ', name: 'dup' } },
        ],
      }),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR', engineCode: '23505' });
    const page = await core.table.page({
      ref: lite('countries'),
      filters: null,
      sort: [],
      offset: 0,
      limit: 1,
    });
    expect(page.rows[0]).toEqual(['NZ', 'Country NZ']);
  });
});

describe('structure', () => {
  it('previews plausible DDL, applies it, and invalidates the schema', async () => {
    const op = {
      kind: 'alterTable' as const,
      ref: lite('countries'),
      changes: [
        {
          kind: 'addColumn' as const,
          column: {
            name: 'flag',
            dataType: 'TEXT',
            nullable: true,
            default: { kind: 'none' as const },
            autoIncrement: false,
            comment: null,
            collation: null,
          },
        },
      ],
    };
    const preview = await core.structure.preview({ connectionId: ids.localSqlite, database: 'main', op });
    expect(preview).toMatchObject({
      statements: ['ALTER TABLE "countries" ADD COLUMN "flag" TEXT'],
      transactional: true,
      confirmation: null,
    });
    const invalidated = record(core, ['schema.invalidated']);
    expect(await core.structure.apply({ connectionId: ids.localSqlite, database: 'main', op })).toEqual({
      status: 'applied',
      executed: 1,
    });
    expect((await core.schema.table({ ref: lite('countries') })).columns.map((c) => c.name)).toEqual([
      'code',
      'name',
      'flag',
    ]);
    await core.drivers.list();
    expect(invalidated).toHaveLength(1);
  });

  it('previews only what a Postgres alterColumn changes, as the core does', async () => {
    const ref = pg('customers');
    const current = (await core.schema.table({ ref })).columns.find((c) => c.name === 'phone');
    if (!current) throw new Error('customers has no phone column');
    const column: ColumnDefinition = {
      name: 'phone',
      dataType: current.dataType,
      nullable: current.nullable,
      default:
        current.default === null
          ? { kind: 'none' as const }
          : { kind: 'expression' as const, sql: current.default },
      autoIncrement: current.autoIncrement,
      comment: current.comment,
      collation: current.collation,
    };
    const preview = (changes: Partial<ColumnDefinition>) =>
      core.structure.preview({
        connectionId: ids.prodEu,
        database: 'shop',
        op: {
          kind: 'alterTable',
          ref,
          changes: [{ kind: 'alterColumn', name: 'phone', column: { ...column, ...changes } }],
        },
      });
    expect(await preview({})).toMatchObject({ statements: [], warnings: [] });
    expect(await preview({ nullable: !current.nullable, comment: 'Mobile', name: 'mobile' })).toMatchObject({
      statements: [
        `ALTER TABLE "public"."customers" ALTER COLUMN "phone" ${current.nullable ? 'SET NOT NULL' : 'DROP NOT NULL'}`,
        `COMMENT ON COLUMN "public"."customers"."phone" IS 'Mobile'`,
        'ALTER TABLE "public"."customers" RENAME COLUMN "phone" TO "mobile"',
      ],
      warnings: [],
    });
    expect(await preview({ dataType: 'text', default: { kind: 'literal', value: 'none' } })).toMatchObject({
      statements: [
        'ALTER TABLE "public"."customers" ALTER COLUMN "phone" TYPE text USING "phone"::text',
        `ALTER TABLE "public"."customers" ALTER COLUMN "phone" SET DEFAULT 'none'`,
      ],
      warnings: ['Changing the type of "phone" may fail or lose precision for existing rows.'],
    });
  });

  it('creates and drops tables', async () => {
    const table = {
      database: 'main',
      schema: null,
      name: 'notes',
      columns: [
        {
          name: 'id',
          dataType: 'INTEGER',
          nullable: false,
          default: { kind: 'none' as const },
          autoIncrement: true,
          comment: null,
          collation: null,
        },
      ],
      primaryKey: ['id'],
      indexes: [],
      foreignKeys: [],
      checks: [],
      uniques: [],
      comment: null,
      options: {},
    };
    await core.structure.apply({
      connectionId: ids.localSqlite,
      database: 'main',
      op: { kind: 'createTable', table },
    });
    expect(
      (await core.schema.objects({ connectionId: ids.localSqlite, database: 'main', schema: null })).map(
        (n) => n.ref.name,
      ),
    ).toContain('notes');
    expect((await core.schema.table({ ref: lite('notes') })).columns[0]).toMatchObject({
      name: 'id',
      dataType: 'INTEGER',
      autoIncrement: true,
    });
    const drop = { kind: 'dropObject' as const, ref: lite('notes'), cascade: false };
    // Dropping is destructive: a local connection confirms it, and the preview carries the token.
    const preview = await core.structure.preview({
      connectionId: ids.localSqlite,
      database: 'main',
      op: drop,
    });
    expect(preview.confirmation).toMatchObject({ level: 'confirmDestructive' });
    expect(
      await core.structure.apply({ connectionId: ids.localSqlite, database: 'main', op: drop }),
    ).toMatchObject({ status: 'needsConfirmation' });
    await core.structure.apply({
      connectionId: ids.localSqlite,
      database: 'main',
      op: drop,
      confirmationToken: preview.confirmation?.token ?? '',
    });
    await expect(core.schema.table({ ref: lite('notes') })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

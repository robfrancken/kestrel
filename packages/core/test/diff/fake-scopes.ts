import type { DiffObjectKind } from '@suite/contracts';
import { DIFF_OBJECT_KINDS } from '@suite/contracts';
import { fakeSql } from '@suite/driver-api';

import { loadScope, type LoadOptions } from '#core/diff/load';
import { column, ddl, peopleTable, setupData, tableDef } from '../schema/setup';

// Two schemas on one FakeDriver connection (WP 5.12): `public` as the target, `staging` as the source, differing in
// a table, a column and a view.

export type ScopesSetup = Awaited<ReturnType<typeof setupScopes>>;

export async function setupScopes(options: Parameters<typeof setupData>[0] = {}) {
  const setup = await setupData(options);
  await setup.behindTheBack(
    ...ddl({ kind: 'createSchema', database: null, name: 'staging' }),
    ...ddl({ kind: 'createTable', table: peopleTable() }),
    ...ddl({
      kind: 'createTable',
      table: peopleTable({ schema: 'staging', columns: [...peopleTable().columns, column('phone')] }),
    }),
    ...ddl({
      kind: 'createTable',
      table: tableDef('audit', [column('id', 'integer', { nullable: false })], {
        schema: 'staging',
        primaryKey: ['id'],
      }),
    }),
    fakeSql.createView({ schema: 'staging', name: 'people_view' }, { schema: 'staging', name: 'people' }),
  );
  const runtime = setup.internals.connections.ready('conn-1');
  const database = runtime.defaultDatabase();

  /** One side's model, loaded through the connection's `meta` session. */
  async function load(schema: string, overrides: Partial<LoadOptions> = {}) {
    const session = await setup.internals.connections.session('conn-1', 'meta', { database });
    return loadScope(
      session,
      { database, schema },
      {
        engine: runtime.config.engine,
        kinds: new Set<DiffObjectKind>(DIFF_OBJECT_KINDS),
        objectKinds: runtime.capabilities?.objectKinds ?? null,
        signal: new AbortController().signal,
        ...overrides,
      },
    );
  }

  return { ...setup, database, load };
}

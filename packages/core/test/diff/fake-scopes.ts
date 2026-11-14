import type { DiffObjectKind, DiffOptions } from '@suite/contracts';
import { DIFF_OBJECT_KINDS } from '@suite/contracts';
import { fakeSql, type FakeDriver } from '@suite/driver-api';

import { compareSchemas } from '#core/diff';
import { loadScope, type LoadOptions } from '#core/diff/load';
import { silentLogger } from '#core/server/logger';
import type { CoreServices } from '#core/services';
import { windowA } from '../runtime/fakes';
import { column, ddl, peopleTable, setupData, tableDef } from '../schema/setup';
import { OPTIONS } from './models';

// Two schemas on one FakeDriver connection (WP 5.12): `public` as the target, `staging` as the source, differing in
// a table, a column and a view.

export type ScopesSetup = Awaited<ReturnType<typeof setupScopes>>;

/** FakeDriver without transactional DDL, as MySQL. */
export const nonTransactional = (fake: FakeDriver) => ({
  ...fake.descriptor,
  capabilitiesFor: (server: Parameters<FakeDriver['descriptor']['capabilitiesFor']>[0]) => ({
    ...fake.descriptor.capabilitiesFor(server),
    transactionalDdl: false,
  }),
});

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

  /** The services a handler gets: the runtime's, with the store, events and logger the diff service uses. */
  const services = {
    ...setup.runtime,
    store: setup.store,
    events: setup.events,
    logger: silentLogger,
  } as unknown as CoreServices;

  /** `staging` compared with `public`, as diff.compare does it. */
  const compare = (options: Partial<DiffOptions> = {}) => {
    const scope = (schema: string) => ({ connectionId: 'conn-1', database, schema });
    return compareSchemas(
      services,
      { source: scope('staging'), target: scope('public'), options: { ...OPTIONS, ...options } },
      windowA,
      new AbortController().signal,
    );
  };

  return { ...setup, database, load, services, compare };
}

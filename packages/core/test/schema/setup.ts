import type {
  ColumnDefinition,
  ConsoleEntry,
  EventPayload,
  StructureOperation,
  TableDefinition,
} from '@suite/contracts';
import { createFakeDialect } from '@suite/driver-api';

import { runtimeInternals } from '../../src/runtime/internals';
import { setupQuery } from '../query/setup';

// One open FakeDriver connection with the runtime's internals, plus helpers to create tables behind the core's back
// (on a `tab:` session, as a query tab would) and to read the console entries the core recorded.

export type DataSetup = Awaited<ReturnType<typeof setupData>>;

const dialect = createFakeDialect();

export function column(name: string, dataType = 'text', overrides: Partial<ColumnDefinition> = {}) {
  return {
    name,
    dataType,
    nullable: true,
    default: { kind: 'none' },
    autoIncrement: false,
    comment: null,
    collation: null,
    ...overrides,
  } satisfies ColumnDefinition;
}

export function tableDef(
  name: string,
  columns: ColumnDefinition[],
  overrides: Partial<TableDefinition> = {},
): TableDefinition {
  return {
    database: null,
    schema: 'public',
    name,
    columns,
    primaryKey: null,
    indexes: [],
    foreignKeys: [],
    checks: [],
    uniques: [],
    comment: null,
    options: {},
    ...overrides,
  };
}

/** The FakeDriver statements for a structure operation. */
export function ddl(op: StructureOperation): string[] {
  return dialect.structure(op, null).statements;
}

/** `people (id serial primary key, name text not null, email text)`. */
export const peopleTable = (overrides: Partial<TableDefinition> = {}): TableDefinition =>
  tableDef(
    'people',
    [
      column('id', 'integer', { nullable: false, autoIncrement: true }),
      column('name', 'text', { nullable: false }),
      column('email'),
    ],
    { primaryKey: ['id'], ...overrides },
  );

export async function setupData(options: Parameters<typeof setupQuery>[0] = {}) {
  const setup = await setupQuery(options);
  const internals = runtimeInternals(setup.runtime);

  /** Runs FakeDriver SQL on a query tab's session, as a user would: the core's caches don't hear of it. */
  async function behindTheBack(...statements: string[]): Promise<void> {
    const tab = await internals.connections.session('conn-1', 'tab:seed');
    for (const sql of statements)
      await tab.execute(sql, {
        origin: 'editor',
        signal: new AbortController().signal,
        batchSize: 100,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      });
  }

  const consoleEntries = (filter: Partial<ConsoleEntry> = {}): ConsoleEntry[] =>
    setup.events
      .of('console.entry')
      .map((e) => e.payload as ConsoleEntry)
      .filter((entry) => Object.entries(filter).every(([k, v]) => entry[k as keyof ConsoleEntry] === v));

  const invalidations = (): EventPayload<'schema.invalidated'>[] =>
    setup.events.of('schema.invalidated').map((e) => e.payload as EventPayload<'schema.invalidated'>);

  return { ...setup, internals, behindTheBack, consoleEntries, invalidations };
}

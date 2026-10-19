import {
  isSuiteError,
  suiteError,
  type ColumnDef,
  type EngineId,
  type ObjectKind,
  type ObjectRef,
} from '@suite/contracts';

import { runtimeInternals } from '../runtime/internals';
import type { CoreServices, ResultSource } from '../services';

// The columns a SQL INSERT writes (ROB-112), for the SQL export and for Copy as SQL INSERT. A generated column takes
// no value: MySQL refuses one (ERROR 3105), and so do MariaDB, Postgres and SQLite. An editable result's INSERT goes
// into its table, so each column is written into the table column it was read from: a name can be an alias, and
// deciding by it would write one column's values into another without an error.

/** A column an INSERT writes: the cell at `index` of each row, into the table column `name`. */
export interface InsertColumn {
  index: number;
  name: string;
}

/** Objects whose columns can be generated. */
const WITH_GENERATED: ReadonlySet<ObjectKind> = new Set(['table', 'partition']);

/**
 * A column name as `engine` compares it: MySQL and MariaDB ignore case, SQLite ignores the case of ASCII letters,
 * and Postgres, like an engine that isn't known, compares exactly.
 */
export function columnKey(engine: EngineId | null): (name: string) => string {
  switch (engine) {
    case 'mysql':
    case 'mariadb':
      return (name) => name.toLowerCase();
    case 'sqlite':
      return (name) => name.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
    default:
      return (name) => name;
  }
}

/**
 * The keys (`key`) of `ref`'s generated columns, read from the catalog now: a cached structure would miss a column
 * another client changed since. The connection must be open. A table dropped since has none to say: every column
 * is written, and a generated one fails on replay.
 */
async function generatedColumns(
  services: Pick<CoreServices, 'connections'>,
  ref: ObjectRef,
  key: (name: string) => string,
): Promise<Set<string>> {
  if (!WITH_GENERATED.has(ref.kind)) return new Set();
  let columns: ColumnDef[];
  try {
    ({ columns } = await runtimeInternals(services).schema.table(ref, { fresh: true }));
  } catch (error) {
    if (isSuiteError(error) && error.code === 'NOT_FOUND') return new Set();
    throw error;
  }
  return new Set(columns.filter((c) => c.generated !== null).map((c) => key(c.name)));
}

/**
 * The columns an INSERT into `ref` writes for rows read from it under its own column `names` (a table export): all
 * but the generated ones. The connection is open: the export opened it to read the rows.
 */
export async function tableInsertColumns(
  services: Pick<CoreServices, 'connections'>,
  ref: ObjectRef,
  names: string[],
): Promise<InsertColumn[]> {
  const key = columnKey(services.connections.info(ref.connectionId)?.engine ?? null);
  const generated = await generatedColumns(services, ref, key);
  return written(
    names.length,
    names.flatMap((name, index) => (generated.has(key(name)) ? [] : [{ index, name }])),
  );
}

/** `kept`, unless it lost every one of the `count` columns it was picked from: an INSERT then gives no value. */
function written(count: number, kept: InsertColumn[]): InsertColumn[] {
  if (count > 0 && kept.length === 0)
    throw suiteError(
      'INVALID_INPUT',
      "These columns can't be written as SQL INSERTs: each is generated or repeats a column already written",
      { hint: 'Include another column of the table.' },
    );
  return kept;
}

/** Whether the rows' connection is open as they were read through it: same engine, same saved version. */
function openAsRead(services: Pick<CoreServices, 'connections'>, source: ResultSource): boolean {
  if (!services.connections.info(source.connectionId)) return false;
  const { config } = runtimeInternals(services).connections.ready(source.connectionId);
  return config.engine === source.engine && config.updatedAt === source.savedAt;
}

/**
 * The columns an INSERT of the columns at `indices` of result `resultId` writes. Into the generic `result`
 * (`intoTable` false): each under its own name. Into the table the rows were read from: each into the table column it
 * was read from (`source.column`; a table page's names are its table's), each table column once among `indices`, and
 * an editable result's generated columns left out. Those are read only while the rows' connection is open as they
 * were read: an export or a copy never opens a connection, nor reads a same-named table on one re-saved since. A
 * result that isn't editable doesn't say which database its table is in. Otherwise every column is written, and a
 * generated one fails on replay instead of being guessed. Refuses `indices` that keep no column.
 */
export async function resultInsertColumns(
  services: Pick<CoreServices, 'connections' | 'results'>,
  resultId: string,
  { indices, intoTable }: { indices: number[]; intoTable: boolean },
): Promise<InsertColumn[]> {
  const { columns, editable } = services.results.info(resultId);
  const picked = indices.flatMap((index) => {
    const column = columns[index];
    return column ? [{ index, column }] : [];
  });
  if (!intoTable) return picked.map(({ index, column }) => ({ index, name: column.name }));
  const source = services.results.sourceOf(resultId);
  const key = columnKey(source?.engine ?? null);
  const generated =
    editable && source && source.connectionId === editable.table.connectionId && openAsRead(services, source)
      ? await generatedColumns(services, editable.table, key)
      : new Set<string>();
  const seen = new Set<string>();
  const kept = picked.flatMap(({ index, column }) => {
    const name = column.source?.column ?? column.name;
    const k = key(name);
    if (generated.has(k) || seen.has(k)) return [];
    seen.add(k);
    return [{ index, name }];
  });
  return written(picked.length, kept);
}

import type { EngineId, ObjectKind, ObjectRef } from '@suite/contracts';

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
 * another client changed since. The connection must be open.
 */
async function generatedColumns(
  services: Pick<CoreServices, 'connections'>,
  ref: ObjectRef,
  key: (name: string) => string,
): Promise<Set<string>> {
  if (!WITH_GENERATED.has(ref.kind)) return new Set();
  const { columns } = await runtimeInternals(services).schema.table(ref, { fresh: true });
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
  return names.flatMap((name, index) => (generated.has(key(name)) ? [] : [{ index, name }]));
}

/** Whether the rows' connection is open as they were read through it: same engine, same saved version. */
function openAsRead(services: Pick<CoreServices, 'connections'>, source: ResultSource): boolean {
  if (!services.connections.info(source.connectionId)) return false;
  const { config } = runtimeInternals(services).connections.ready(source.connectionId);
  return config.engine === source.engine && config.updatedAt === source.savedAt;
}

/**
 * The columns an INSERT of result `resultId` writes. A result that isn't editable writes every column under its own
 * name. An editable one writes each column into the table column it was read from (`source.column`; a table page's
 * names are its table's), each table column once, and leaves the table's generated columns out. Those are read only
 * while the rows' connection is open as they were read: an export never opens a connection, nor reads a same-named
 * table on one re-saved since. Otherwise every column is written, and a generated one fails on replay instead of
 * being guessed.
 */
export async function resultInsertColumns(
  services: Pick<CoreServices, 'connections' | 'results'>,
  resultId: string,
): Promise<InsertColumn[]> {
  const { columns, editable } = services.results.info(resultId);
  if (!editable) return columns.map((column, index) => ({ index, name: column.name }));
  const source = services.results.sourceOf(resultId);
  const key = columnKey(source?.engine ?? null);
  const generated =
    source && source.connectionId === editable.table.connectionId && openAsRead(services, source)
      ? await generatedColumns(services, editable.table, key)
      : new Set<string>();
  const written = new Set<string>();
  return columns.flatMap((column, index) => {
    const name = column.source?.column ?? column.name;
    const k = key(name);
    if (generated.has(k) || written.has(k)) return [];
    written.add(k);
    return [{ index, name }];
  });
}

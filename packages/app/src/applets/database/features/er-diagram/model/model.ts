import type { ObjectRef, TableStructure } from '@suite/contracts';

// The ER diagram's model (WP 5.8 plan §2.3): the tables of one scope with their columns and key markers, and one edge
// per foreign key, built from the structures schema.tables or schema.table returned. A table a key points to that
// wasn't read (another schema or database, or past related mode's last hop) is a stub with its name only. Names are
// kept as the server sent them: the canvas and the exports make them safe to show.

export interface DiagramScope {
  connectionId: string;
  database: string | null;
  schema: string | null;
}

export interface DiagramColumn {
  name: string;
  dataType: string;
  nullable: boolean;
  primaryKey: boolean;
  /** Part of any of the table's foreign keys. */
  foreignKey: boolean;
  /** A one-column unique constraint or unique index. */
  unique: boolean;
}

export interface DiagramTable {
  key: string;
  ref: ObjectRef;
  columns: DiagramColumn[];
  comment: string | null;
  /** Outside the scope, or not read: drawn with its name only. */
  stub: boolean;
}

export interface DiagramEdge {
  /** Unique in the diagram: the referencing table's key and the constraint's name. */
  id: string;
  name: string;
  /** The referencing table and its key columns, in key order. */
  from: { key: string; columns: string[] };
  /** The referenced table and its columns, in the same order. */
  to: { key: string; columns: string[] };
  /** False when the key columns are exactly the referencing table's primary key or a unique key. */
  many: boolean;
  /** Any key column is nullable. */
  optional: boolean;
  self: boolean;
}

export interface DiagramModel {
  scope: DiagramScope;
  /** Sorted by key, so the layout is the same every time. */
  tables: DiagramTable[];
  edges: DiagramEdge[];
}

/**
 * Whether a search result is in the diagram's scope: its schema, and its database unless either names none. An engine
 * whose search names no database (SQLite answers null, while its tab is on `main`) searches the current one only.
 */
export function inScope(
  ref: Pick<ObjectRef, 'database' | 'schema'>,
  scope: { database: string | null; schema: string | null },
): boolean {
  return (
    (scope.database === null || ref.database === null || ref.database === scope.database) &&
    ref.schema === scope.schema
  );
}

/** A table's identity in the diagram: its database, schema and name. */
export function tableKey(ref: Pick<ObjectRef, 'database' | 'schema' | 'name'>): string {
  return JSON.stringify([ref.database, ref.schema, ref.name]);
}

/**
 * The table a foreign key, or a `referencedBy` entry, names from `from`. On an engine with schemas the name is a
 * schema of the same database; without (MySQL, MariaDB), a non-null name is another database. Null is `from`'s own.
 */
export function otherTable(
  from: ObjectRef,
  schemaOrDatabase: string | null,
  name: string,
  hasSchemas: boolean,
): ObjectRef {
  const elsewhere = schemaOrDatabase ?? (hasSchemas ? from.schema : from.database);
  return {
    connectionId: from.connectionId,
    database: hasSchemas ? from.database : elsewhere,
    schema: hasSchemas ? elsewhere : from.schema,
    name,
    kind: 'table',
  };
}

const sameSet = (a: readonly string[], b: readonly (string | null)[]): boolean =>
  a.length === b.length && a.every((name) => b.includes(name));

/** The table's one-row-per-value keys: its primary key, unique constraints and unique indexes on plain columns. */
function uniqueKeys(table: TableStructure): string[][] {
  const keys = table.uniques.map((u) => u.columns);
  if (table.primaryKey) keys.push(table.primaryKey);
  for (const index of table.indexes)
    if (index.unique && !index.primary && index.columns.every((c) => c.name !== null))
      keys.push(index.columns.map((c) => c.name ?? ''));
  return keys;
}

export function buildModel(
  structures: readonly TableStructure[],
  scope: DiagramScope,
  hasSchemas: boolean,
): DiagramModel {
  const tables = new Map<string, DiagramTable>();
  const read: TableStructure[] = [];
  for (const structure of structures) {
    const key = tableKey(structure.ref);
    if (tables.has(key)) continue;
    read.push(structure);
    const keyed = new Set(structure.foreignKeys.flatMap((fk) => fk.columns));
    const single = new Set(uniqueKeys(structure).flatMap((columns) => (columns.length === 1 ? columns : [])));
    tables.set(key, {
      key,
      ref: structure.ref,
      columns: structure.columns.map((column) => ({
        name: column.name,
        dataType: column.dataType,
        nullable: column.nullable,
        primaryKey: column.isPrimaryKey,
        foreignKey: keyed.has(column.name),
        unique: !column.isPrimaryKey && single.has(column.name),
      })),
      comment: structure.comment,
      stub: false,
    });
  }

  const edges: DiagramEdge[] = [];
  for (const structure of read) {
    const from = tableKey(structure.ref);
    const nullable = new Set(structure.columns.filter((c) => c.nullable).map((c) => c.name));
    const unique = uniqueKeys(structure);
    structure.foreignKeys.forEach((fk, i) => {
      const target = otherTable(structure.ref, fk.referencedSchema, fk.referencedTable, hasSchemas);
      const to = tableKey(target);
      if (!tables.has(to)) tables.set(to, { key: to, ref: target, columns: [], comment: null, stub: true });
      const name = fk.name === '' ? `fk_${i + 1}` : fk.name;
      edges.push({
        id: `${from}\u0000${name}`,
        name,
        from: { key: from, columns: [...fk.columns] },
        to: { key: to, columns: [...fk.referencedColumns] },
        many: !unique.some((columns) => sameSet(fk.columns, columns)),
        optional: fk.columns.some((column) => nullable.has(column)),
        self: from === to,
      });
    });
  }

  return {
    scope,
    tables: [...tables.values()].sort((a, b) => compare(a.key, b.key)),
    edges: edges.sort((a, b) => compare(a.id, b.id)),
  };
}

/** Code-unit order, the same in every locale. */
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

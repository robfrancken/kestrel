import type { CellValue, FilterGroup, ObjectRef, TableStructure } from '@suite/contracts';

import { eqAll } from './filters';

// The other table a foreign key names (database 1.x §3.4). Engines with schemas report the referenced schema;
// MySQL and MariaDB have none and report the *other database* in the same field (`otherDatabase` in the MySQL
// introspector), null when it's this one. Open referenced row, the picker and Referenced by all go through here.

/**
 * The table a foreign key or a `referencedBy` entry names, seen from `from`. `schemas` is
 * `DriverCapabilities.schemas`: true → `named.schema` is a schema; false → it is another database.
 */
export function relatedRef(
  from: ObjectRef,
  named: { schema: string | null; table: string },
  schemas: boolean,
): ObjectRef {
  return {
    connectionId: from.connectionId,
    database: schemas ? from.database : (named.schema ?? from.database),
    schema: schemas ? (named.schema ?? from.schema) : from.schema,
    name: named.table,
    kind: 'table',
  };
}

/**
 * DATA-7: the referenced table filtered with `eq` on every referenced column, from this row's values of every
 * column of the key (so multi-column keys find exactly their row); null when a value is NULL or the column is in
 * no foreign key.
 */
export function referencedRowTarget(
  from: ObjectRef,
  structure: Pick<TableStructure, 'foreignKeys'> | null,
  column: string,
  valueOf: (column: string) => CellValue,
  schemas: boolean,
): { ref: ObjectRef; filters: FilterGroup } | null {
  const fk = structure?.foreignKeys.find((candidate) => candidate.columns.includes(column));
  if (!fk) return null;
  const values = fk.columns.map(valueOf);
  if (values.some((value) => value === null)) return null;
  return {
    ref: relatedRef(from, { schema: fk.referencedSchema, table: fk.referencedTable }, schemas),
    filters: eqAll(fk.referencedColumns, values),
  };
}

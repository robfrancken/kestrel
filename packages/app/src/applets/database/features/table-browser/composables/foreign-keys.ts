import type { CellValue, FilterGroup, ObjectRef, TableStructure } from '@suite/contracts';

import { emptyFilter, filterId } from './operators';

// Following a foreign key (WP 2.2 item 8, DATA-7): the referenced table, filtered with `eq` on every referenced
// column, using this row's values of every column of the key (so multi-column keys find exactly their row).

export function foreignKeyTarget(
  ref: ObjectRef,
  structure: Pick<TableStructure, 'foreignKeys'> | null,
  column: string,
  valueOf: (column: string) => CellValue,
): { ref: ObjectRef; filters: FilterGroup } | null {
  const fk = structure?.foreignKeys.find((candidate) => candidate.columns.includes(column));
  if (!fk) return null;
  const values = fk.columns.map(valueOf);
  if (values.some((value) => value === null)) return null;
  return {
    ref: {
      connectionId: ref.connectionId,
      database: ref.database,
      schema: fk.referencedSchema ?? ref.schema,
      name: fk.referencedTable,
      kind: 'table',
    },
    filters: {
      ...emptyFilter(),
      items: fk.referencedColumns.map((referenced, i) => ({
        type: 'condition' as const,
        id: filterId(),
        enabled: true,
        column: referenced,
        operator: 'eq' as const,
        value: values[i] ?? null,
      })),
    },
  };
}

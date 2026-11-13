import type { ColumnDef, IndexDef, TableStructure } from '@suite/contracts';

import type { Translate } from './context';

// What a table's structure overview shows (UI-15; UI-27, board NebStructure): what a foreign key points at, a
// counter's default as "next number", and an index's columns.

/** What a single-column foreign key on `column` points at ("customers.id"), or null. */
export function referenceOf(column: ColumnDef, structure: TableStructure): string | null {
  const key = structure.foreignKeys.find((fk) => fk.columns.length === 1 && fk.columns[0] === column.name);
  return key ? `${key.referencedTable}.${key.referencedColumns[0] ?? ''}` : null;
}

/** What a new row gets when it leaves the column out: "next number", a generated expression, or the default. */
export function columnDefault(column: ColumnDef, t: Translate): string {
  if (column.generated)
    return t(column.generated.stored ? 'structure.columns.generatedStored' : 'structure.columns.generated', {
      expression: column.generated.expression,
    });
  if (column.autoIncrement || column.identity) return t('structure.words.nextNumber');
  return column.default ?? '';
}

/** An index's columns, in order, each with "desc" when it sorts down. */
export const indexParts = (index: IndexDef): string[] =>
  index.columns.map((c) =>
    [c.name ?? c.expression ?? '', c.order === 'desc' ? 'desc' : ''].filter(Boolean).join(' '),
  );

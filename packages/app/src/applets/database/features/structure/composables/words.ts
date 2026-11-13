import type { ColumnDef, IndexDef, TableStructure } from '@suite/contracts';

import type { Translate } from './context';

// A table's structure in words (UI-15, board NebStructure): what the overview shows before anyone changes anything.
// A column's type names its key or what it points at ("bigint → customers.id"), a counter's default is "next
// number", and the tables that point here are one sentence.

const list = (items: readonly string[], locale: string): string =>
  new Intl.ListFormat(locale, { type: 'conjunction' }).format(items);

/** "bigint · primary key", "bigint → customers.id", or the type alone. */
export function columnType(column: ColumnDef, structure: TableStructure, t: Translate): string {
  if (column.isPrimaryKey) return t('structure.words.primaryKey', { type: column.dataType });
  const key = structure.foreignKeys.find((fk) => fk.columns.length === 1 && fk.columns[0] === column.name);
  if (!key) return column.dataType;
  const target = `${key.referencedTable}.${key.referencedColumns[0] ?? ''}`;
  return t('structure.words.references', { type: column.dataType, target });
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

/** An index's columns, in order, with "· unique" when it is. */
export function indexColumns(index: IndexDef, t: Translate, locale: string): string {
  const parts = index.columns.map((c) =>
    [c.name ?? c.expression ?? '', c.order === 'desc' ? 'desc' : ''].filter(Boolean).join(' '),
  );
  const columns = list(parts, locale);
  return index.unique ? t('structure.words.unique', { columns }) : columns;
}

/** "order_items.order_id and refunds.order_id point here.", or that nothing does. */
export function referencedBy(structure: TableStructure, t: Translate, locale: string): string {
  const from = structure.referencedBy.map((r) => `${r.table}.${r.columns.join(', ')}`);
  if (from.length === 0) return t('structure.words.referencedByNone');
  return t(from.length === 1 ? 'structure.words.referencedByOne' : 'structure.words.referencedBy', {
    tables: list(from, locale),
  });
}

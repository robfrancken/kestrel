import type { ObjectKind, TableStructure } from '@suite/contracts';

/** Kinds whose rows can be edited by key. */
const EDITABLE_KINDS: ReadonlySet<ObjectKind> = new Set(['table', 'partition']);

/**
 * The columns that identify a row (spec 02 §5.12, DATA-11): the primary key, else the first unique key whose columns
 * are all NOT NULL (unique constraints first, then plain unique indexes on columns), else null.
 */
export function keyColumns(structure: TableStructure, kind: ObjectKind): string[] | null {
  if (!EDITABLE_KINDS.has(kind)) return null;
  if (structure.primaryKey && structure.primaryKey.length > 0) return [...structure.primaryKey];
  const notNull = new Set(structure.columns.filter((c) => !c.nullable).map((c) => c.name));
  const fromIndexes = structure.indexes
    .filter((i) => i.unique && !i.primary && i.where === null)
    .filter((i) => i.columns.every((c) => c.name !== null && c.expression === null))
    .map((i) => i.columns.map((c) => c.name ?? ''));
  const candidates = [...structure.uniques.map((u) => u.columns), ...fromIndexes];
  const key = candidates.find((columns) => columns.length > 0 && columns.every((c) => notNull.has(c)));
  return key ? [...key] : null;
}

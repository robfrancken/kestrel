import type { ColumnDef, ObjectRef, TableStructure } from '@suite/contracts';

// The display column of a referenced table (database 1.x §3.2): what the picker shows and searches next to the key.

/** Well-known names, in order of preference (case-insensitive). */
export const DISPLAY_NAMES = [
  'name',
  'title',
  'label',
  'display_name',
  'full_name',
  'username',
  'email',
  'slug',
  'code',
];

/**
 * The saved choice "Keys only": shown and searched by the key alone, even when a column would qualify. No column can
 * be named this, so it never collides with a real choice.
 */
export const KEYS_ONLY = '';

/** Character types across engines, by their name without a length (`varchar(255)` → `varchar`). */
const TEXT_TYPES = new Set([
  'char',
  'character',
  'bpchar',
  'nchar',
  'national character',
  'varchar',
  'character varying',
  'national character varying',
  'nvarchar',
  'varchar2',
  'nvarchar2',
  'text',
  'tinytext',
  'mediumtext',
  'longtext',
  'ntext',
  'citext',
  'clob',
  'nclob',
  'string',
]);

const typeName = (type: string): string => type.toLowerCase().replace(/\(.*$/, '').trim();

/** char, varchar, text, citext, nvarchar, clob…, by `baseType` or `dataType`; never JSON, binary or an enum. */
export function isTextColumn(column: Pick<ColumnDef, 'baseType' | 'dataType' | 'enumValues'>): boolean {
  if (column.enumValues !== null && column.enumValues.length > 0) return false;
  return TEXT_TYPES.has(typeName(column.baseType)) || TEXT_TYPES.has(typeName(column.dataType));
}

/** The non-key text columns, in table order: the choices for "Shown by". */
export function displayChoices(
  target: Pick<TableStructure, 'columns'>,
  keyColumns: readonly string[],
): string[] {
  return target.columns.filter((c) => !keyColumns.includes(c.name) && isTextColumn(c)).map((c) => c.name);
}

/**
 * The first that applies: the override while that column is a choice (KEYS_ONLY: none); a DISPLAY_NAMES match; a
 * name ending in "name"; the first text column; null (keys only).
 */
export function pickDisplayColumn(
  target: Pick<TableStructure, 'columns'>,
  keyColumns: readonly string[],
  override: string | null,
): string | null {
  if (override === KEYS_ONLY) return null;
  const choices = displayChoices(target, keyColumns);
  if (override !== null && choices.includes(override)) return override;
  const lower = choices.map((name) => name.toLowerCase());
  for (const wanted of DISPLAY_NAMES) {
    const found = lower.indexOf(wanted);
    if (found >= 0) return choices[found] ?? null;
  }
  const named = lower.findIndex((name) => name.endsWith('name'));
  return choices[named >= 0 ? named : 0] ?? null;
}

/** Where the user's choice for a referenced table is kept (`uiState`). */
export const fkDisplayKey = (connectionId: string, ref: ObjectRef): string =>
  `tableBrowser.fkDisplay:${connectionId}:${ref.database}.${ref.schema}.${ref.name}`;

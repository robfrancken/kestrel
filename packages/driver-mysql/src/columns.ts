import type { ColumnMeta } from '@suite/contracts';

import { cellKind, typeNameOf, type FieldInfo } from './values';

// Result metadata (WP 1.2 item 3): `source` from the field packet's db, orgTable and orgName; type and kind from
// its type, charset and flags. And `command` from the statement's first keyword.

/** The parts of a mysql2 column definition packet this module reads. */
export interface ColumnField extends FieldInfo {
  name: string;
  table: string;
  orgTable: string;
  orgName: string;
  schema: string;
}

const NOT_NULL_FLAG = 1;

export function toColumnMeta(field: ColumnField): ColumnMeta {
  return {
    name: field.name,
    typeName: typeNameOf(field),
    kind: cellKind(field),
    nullable: (field.flags & NOT_NULL_FLAG) === 0,
    source:
      field.orgTable && field.orgName
        ? { database: field.schema || null, schema: null, table: field.orgTable, column: field.orgName }
        : null,
  };
}

/** Keywords that name what CREATE, ALTER and DROP act on. */
const OBJECT_WORDS = new Set([
  'TABLE',
  'VIEW',
  'INDEX',
  'DATABASE',
  'SCHEMA',
  'FUNCTION',
  'PROCEDURE',
  'TRIGGER',
  'EVENT',
  'USER',
  'ROLE',
  'SEQUENCE',
  'SERVER',
  'TABLESPACE',
]);
const TWO_WORD = new Set(['CREATE', 'ALTER', 'DROP', 'RENAME', 'TRUNCATE', 'START']);

/** The statement's first keyword, plus the object word for DDL ('CREATE TABLE') and 'START TRANSACTION'. */
export function commandOf(sql: string): string | null {
  const code = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(--\s|#)[^\n]*/g, ' ')
    .replace(/^[\s(]+/, '');
  const words = code.toUpperCase().match(/[A-Z_]+/g) ?? [];
  const first = words[0];
  if (!first) return null;
  if (!TWO_WORD.has(first)) return first;
  if (first === 'START') return words[1] === 'TRANSACTION' ? 'START TRANSACTION' : first;
  if (first === 'TRUNCATE') return 'TRUNCATE TABLE';
  const object = words.slice(1, 8).find((word) => OBJECT_WORDS.has(word));
  return object ? `${first} ${object}` : first;
}

import type { DataTypeSpec } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';
import { createSqliteDialect } from '@suite/driver-sqlite/family';

// The libSQL dialect (WP 5.7 plan §2.9): SQLite's, under its own engine id, with libSQL's vector types in the type
// picker, and a table rebuild without PRAGMA legacy_alter_table, which libSQL servers refuse.

const VECTOR_TYPES: readonly (readonly [name: string, alias: string])[] = [
  ['F32_BLOB', 'FLOAT32'],
  ['F64_BLOB', 'FLOAT64'],
  ['F16_BLOB', 'FLOAT16'],
  ['FB16_BLOB', 'FLOATB16'],
  ['F8_BLOB', 'FLOAT8'],
  ['F1BIT_BLOB', 'FLOAT1BIT'],
];

/** A vector column's type takes its dimensions as its length: `F32_BLOB(3)`. */
const vectorTypes = (): DataTypeSpec[] =>
  VECTOR_TYPES.map(([name, alias]) => ({ name, category: 'binary', params: 'length', aliases: [alias] }));

export function createLibsqlDialect(): Dialect {
  const sqlite = createSqliteDialect({ legacyAlterTable: false });
  return {
    ...sqlite,
    engine: 'libsql',
    typeCatalog: () => [...sqlite.typeCatalog(), ...vectorTypes()],
  };
}

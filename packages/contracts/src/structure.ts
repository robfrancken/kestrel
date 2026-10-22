import { z } from 'zod';

import { boundedList, type BoundedList } from './bounded';
import { ObjectRefSchema, type ObjectRef } from './objects';
import { CellValueSchema, type CellValue } from './values';

// Spec 02 §2.4: table structure (introspected) and structure changes (requested).

export interface ColumnDef {
  name: string;
  ordinal: number;
  dataType: string; // display form, e.g. 'character varying(255)', 'int unsigned'
  baseType: string; // e.g. 'varchar', 'int'
  length: number | null;
  precision: number | null;
  scale: number | null;
  nullable: boolean;
  default: string | null; // SQL expression text as reported by the database
  autoIncrement: boolean; // serial, identity, auto_increment, SQLite INTEGER PRIMARY KEY
  identity: 'always' | 'byDefault' | null;
  generated: { expression: string; stored: boolean } | null;
  comment: string | null;
  collation: string | null;
  enumValues: string[] | null;
  isPrimaryKey: boolean;
  foreignKey: { schema: string | null; table: string; column: string } | null; // single-column FK shortcut for grid arrows
}

export interface IndexDef {
  name: string;
  columns: { name: string | null; expression: string | null; order: 'asc' | 'desc' | null }[];
  unique: boolean;
  primary: boolean;
  method: string | null;
  where: string | null; // partial index predicate
}

export type FkAction = 'noAction' | 'restrict' | 'cascade' | 'setNull' | 'setDefault';

export interface ForeignKeyDef {
  name: string;
  columns: string[];
  referencedSchema: string | null;
  referencedTable: string;
  referencedColumns: string[];
  onUpdate: FkAction;
  onDelete: FkAction;
}

export interface CheckDef {
  name: string;
  expression: string;
}
export interface UniqueDef {
  name: string;
  columns: string[];
}
export interface TriggerDef {
  name: string;
  timing: string;
  events: string[];
  definition: string;
  enabled: boolean;
}

export interface TableStructure {
  ref: ObjectRef;
  columns: ColumnDef[];
  primaryKey: string[] | null;
  indexes: IndexDef[];
  foreignKeys: ForeignKeyDef[];
  referencedBy: { schema: string | null; table: string; name: string; columns: string[] }[];
  checks: CheckDef[];
  uniques: UniqueDef[];
  triggers: TriggerDef[];
  comment: string | null;
  info: Record<string, string>; // engine-specific facts for the Info tab (owner, engine, collation, size…)
  definition: string | null; // views and materialized views
}

export interface DataTypeSpec {
  name: string;
  category:
    | 'numeric'
    | 'text'
    | 'datetime'
    | 'boolean'
    | 'binary'
    | 'json'
    | 'uuid'
    | 'network'
    | 'geometry'
    | 'array'
    | 'enum'
    | 'other';
  params: 'none' | 'length' | 'precision' | 'precisionScale';
  defaultLength?: number;
  aliases?: string[];
  userDefined?: boolean;
}

export type DefaultValue =
  | { kind: 'none' }
  | { kind: 'null' }
  | { kind: 'literal'; value: CellValue }
  | { kind: 'expression'; sql: string };

export interface ColumnDefinition {
  name: string;
  dataType: string; // full type text, e.g. 'varchar(255)'
  nullable: boolean;
  default: DefaultValue;
  autoIncrement: boolean;
  comment: string | null;
  collation: string | null;
}

export interface IndexDefinition {
  name: string | null; // null = let the dialect generate one
  columns: { name?: string; expression?: string; order?: 'asc' | 'desc' }[];
  unique: boolean;
  method?: string;
  where?: string;
  concurrently?: boolean; // Postgres only; never inside a transaction
}

export interface ForeignKeyDefinition {
  name: string | null;
  columns: string[];
  referencedSchema: string | null;
  referencedTable: string;
  referencedColumns: string[];
  onUpdate: FkAction;
  onDelete: FkAction;
}

export interface TableDefinition {
  database: string | null;
  schema: string | null;
  name: string;
  columns: ColumnDefinition[];
  primaryKey: string[] | null;
  indexes: IndexDefinition[];
  foreignKeys: ForeignKeyDefinition[];
  checks: { name: string | null; expression: string }[];
  uniques: { name: string | null; columns: string[] }[];
  comment: string | null;
  options: Record<string, string>; // e.g. MySQL ENGINE, DEFAULT CHARSET, COLLATE
}

export type TableChange =
  | { kind: 'addColumn'; column: ColumnDefinition; after?: string | null } // after: MySQL only; null = FIRST
  | { kind: 'alterColumn'; name: string; column: ColumnDefinition } // full new definition; dialect emits only differences
  | { kind: 'dropColumn'; name: string }
  | { kind: 'renameColumn'; name: string; newName: string }
  | { kind: 'addIndex'; index: IndexDefinition }
  | { kind: 'dropIndex'; name: string }
  | { kind: 'addForeignKey'; foreignKey: ForeignKeyDefinition }
  | { kind: 'dropForeignKey'; name: string }
  | { kind: 'addCheck'; name: string | null; expression: string }
  | { kind: 'dropCheck'; name: string }
  | { kind: 'addUnique'; name: string | null; columns: string[] }
  | { kind: 'dropUnique'; name: string }
  | { kind: 'setPrimaryKey'; columns: string[] | null }
  | { kind: 'setComment'; comment: string | null };

export type StructureOperation =
  | { kind: 'createTable'; table: TableDefinition }
  | { kind: 'alterTable'; ref: ObjectRef; changes: TableChange[] }
  | { kind: 'dropObject'; ref: ObjectRef; cascade: boolean } // any kind, including schema and database
  | { kind: 'truncateTable'; ref: ObjectRef; restartIdentity: boolean; cascade: boolean }
  | { kind: 'renameObject'; ref: ObjectRef; newName: string }
  | { kind: 'createSchema'; database: string | null; name: string }
  | { kind: 'createDatabase'; name: string; options: Record<string, string> };

export const ColumnDefSchema = z.object({
  name: z.string(),
  ordinal: z.number().int(),
  dataType: z.string(),
  baseType: z.string(),
  length: z.number().nullable(),
  precision: z.number().nullable(),
  scale: z.number().nullable(),
  nullable: z.boolean(),
  default: z.string().nullable(),
  autoIncrement: z.boolean(),
  identity: z.enum(['always', 'byDefault']).nullable(),
  generated: z.object({ expression: z.string(), stored: z.boolean() }).nullable(),
  comment: z.string().nullable(),
  collation: z.string().nullable(),
  enumValues: z.array(z.string()).nullable(),
  isPrimaryKey: z.boolean(),
  foreignKey: z.object({ schema: z.string().nullable(), table: z.string(), column: z.string() }).nullable(),
});

export const IndexDefSchema = z.object({
  name: z.string(),
  columns: z.array(
    z.object({
      name: z.string().nullable(),
      expression: z.string().nullable(),
      order: z.enum(['asc', 'desc']).nullable(),
    }),
  ),
  unique: z.boolean(),
  primary: z.boolean(),
  method: z.string().nullable(),
  where: z.string().nullable(),
});

export const FkActionSchema = z.enum(['noAction', 'restrict', 'cascade', 'setNull', 'setDefault']);

export const ForeignKeyDefSchema = z.object({
  name: z.string(),
  columns: z.array(z.string()),
  referencedSchema: z.string().nullable(),
  referencedTable: z.string(),
  referencedColumns: z.array(z.string()),
  onUpdate: FkActionSchema,
  onDelete: FkActionSchema,
});

export const CheckDefSchema = z.object({ name: z.string(), expression: z.string() });
export const UniqueDefSchema = z.object({ name: z.string(), columns: z.array(z.string()) });
export const TriggerDefSchema = z.object({
  name: z.string(),
  timing: z.string(),
  events: z.array(z.string()),
  definition: z.string(),
  enabled: z.boolean(),
});

export const TableStructureSchema = z.object({
  ref: ObjectRefSchema,
  columns: z.array(ColumnDefSchema),
  primaryKey: z.array(z.string()).nullable(),
  indexes: z.array(IndexDefSchema),
  foreignKeys: z.array(ForeignKeyDefSchema),
  referencedBy: z.array(
    z.object({
      schema: z.string().nullable(),
      table: z.string(),
      name: z.string(),
      columns: z.array(z.string()),
    }),
  ),
  checks: z.array(CheckDefSchema),
  uniques: z.array(UniqueDefSchema),
  triggers: z.array(TriggerDefSchema),
  comment: z.string().nullable(),
  info: z.record(z.string(), z.string()),
  definition: z.string().nullable(),
});

/** `schema.tables` (WP 5.8): at most this many tables of one scope in one answer. */
export const SCHEMA_TABLES_MAX = 2_000;
/** `schema.tables`: at most this much JSON in UTF-8, so the answer stays well under one message's 16 MB (02 §4.5). */
export const SCHEMA_TABLES_MAX_BYTES = 8 * 1024 * 1024;

export const SchemaTablesSchema = boundedList(TableStructureSchema, SCHEMA_TABLES_MAX);

/**
 * `schema.tables`'s answer from a scope's tables, in their order: the first `SCHEMA_TABLES_MAX` of them, stopping
 * before the one that would take the answer's JSON past `SCHEMA_TABLES_MAX_BYTES`. `truncated` when any was left out.
 * The core and the mock both answer through it.
 */
export function capSchemaTables(tables: readonly TableStructure[]): BoundedList<TableStructure> {
  const encoder = new TextEncoder();
  const items: TableStructure[] = [];
  // `{"items":[` and `],"truncated":false}`, then each item and its comma.
  let bytes = JSON.stringify({ items: [], truncated: false }).length;
  for (const table of tables.slice(0, SCHEMA_TABLES_MAX)) {
    bytes += encoder.encode(JSON.stringify(table)).length + (items.length > 0 ? 1 : 0);
    if (bytes > SCHEMA_TABLES_MAX_BYTES) return { items, truncated: true };
    items.push(table);
  }
  return { items, truncated: tables.length > SCHEMA_TABLES_MAX };
}

export const DataTypeSpecSchema = z.object({
  name: z.string(),
  category: z.enum([
    'numeric',
    'text',
    'datetime',
    'boolean',
    'binary',
    'json',
    'uuid',
    'network',
    'geometry',
    'array',
    'enum',
    'other',
  ]),
  params: z.enum(['none', 'length', 'precision', 'precisionScale']),
  defaultLength: z.number().optional(),
  aliases: z.array(z.string()).optional(),
  userDefined: z.boolean().optional(),
});

export const DefaultValueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('null') }),
  z.object({ kind: z.literal('literal'), value: CellValueSchema }),
  z.object({ kind: z.literal('expression'), sql: z.string() }),
]);

export const ColumnDefinitionSchema = z.object({
  name: z.string(),
  dataType: z.string(),
  nullable: z.boolean(),
  default: DefaultValueSchema,
  autoIncrement: z.boolean(),
  comment: z.string().nullable(),
  collation: z.string().nullable(),
});

export const IndexDefinitionSchema = z.object({
  name: z.string().nullable(),
  columns: z.array(
    z.object({
      name: z.string().optional(),
      expression: z.string().optional(),
      order: z.enum(['asc', 'desc']).optional(),
    }),
  ),
  unique: z.boolean(),
  method: z.string().optional(),
  where: z.string().optional(),
  concurrently: z.boolean().optional(),
});

export const ForeignKeyDefinitionSchema = z.object({
  name: z.string().nullable(),
  columns: z.array(z.string()),
  referencedSchema: z.string().nullable(),
  referencedTable: z.string(),
  referencedColumns: z.array(z.string()),
  onUpdate: FkActionSchema,
  onDelete: FkActionSchema,
});

export const TableDefinitionSchema = z.object({
  database: z.string().nullable(),
  schema: z.string().nullable(),
  name: z.string(),
  columns: z.array(ColumnDefinitionSchema),
  primaryKey: z.array(z.string()).nullable(),
  indexes: z.array(IndexDefinitionSchema),
  foreignKeys: z.array(ForeignKeyDefinitionSchema),
  checks: z.array(z.object({ name: z.string().nullable(), expression: z.string() })),
  uniques: z.array(z.object({ name: z.string().nullable(), columns: z.array(z.string()) })),
  comment: z.string().nullable(),
  options: z.record(z.string(), z.string()),
});

export const TableChangeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('addColumn'),
    column: ColumnDefinitionSchema,
    after: z.string().nullable().optional(),
  }),
  z.object({ kind: z.literal('alterColumn'), name: z.string(), column: ColumnDefinitionSchema }),
  z.object({ kind: z.literal('dropColumn'), name: z.string() }),
  z.object({ kind: z.literal('renameColumn'), name: z.string(), newName: z.string() }),
  z.object({ kind: z.literal('addIndex'), index: IndexDefinitionSchema }),
  z.object({ kind: z.literal('dropIndex'), name: z.string() }),
  z.object({ kind: z.literal('addForeignKey'), foreignKey: ForeignKeyDefinitionSchema }),
  z.object({ kind: z.literal('dropForeignKey'), name: z.string() }),
  z.object({ kind: z.literal('addCheck'), name: z.string().nullable(), expression: z.string() }),
  z.object({ kind: z.literal('dropCheck'), name: z.string() }),
  z.object({ kind: z.literal('addUnique'), name: z.string().nullable(), columns: z.array(z.string()) }),
  z.object({ kind: z.literal('dropUnique'), name: z.string() }),
  z.object({ kind: z.literal('setPrimaryKey'), columns: z.array(z.string()).nullable() }),
  z.object({ kind: z.literal('setComment'), comment: z.string().nullable() }),
]);

export const StructureOperationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('createTable'), table: TableDefinitionSchema }),
  z.object({ kind: z.literal('alterTable'), ref: ObjectRefSchema, changes: z.array(TableChangeSchema) }),
  z.object({ kind: z.literal('dropObject'), ref: ObjectRefSchema, cascade: z.boolean() }),
  z.object({
    kind: z.literal('truncateTable'),
    ref: ObjectRefSchema,
    restartIdentity: z.boolean(),
    cascade: z.boolean(),
  }),
  z.object({ kind: z.literal('renameObject'), ref: ObjectRefSchema, newName: z.string() }),
  z.object({ kind: z.literal('createSchema'), database: z.string().nullable(), name: z.string() }),
  z.object({
    kind: z.literal('createDatabase'),
    name: z.string(),
    options: z.record(z.string(), z.string()),
  }),
]);

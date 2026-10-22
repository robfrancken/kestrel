import {
  DIFF_OBJECT_KINDS,
  type ColumnDef,
  type DiffItem,
  type DiffOptions,
  type EngineId,
  type ObjectKind,
  type ObjectRef,
  type StructureOperation,
  type TableChange,
  type TableStructure,
} from '@suite/contracts';
import { createFakeDialect, type Dialect } from '@suite/driver-api';

import type { ScopeModel } from '#core/diff/model';

// Hand-built schema models for the pure diff tests (WP 5.12): columns, tables and scopes in the shapes the drivers'
// introspectors return, and the options and summaries every diff test uses.

/** Every kind; whitespace, column order, owner, grants and tablespace ignored. */
export const OPTIONS: DiffOptions = {
  ignoreWhitespace: true,
  ignoreColumnOrder: true,
  ignoreComments: false,
  ignoreOwner: true,
  ignoreGrants: true,
  ignoreTablespace: true,
  kinds: [...DIFF_OBJECT_KINDS],
  renames: [],
};

/** `kind:change:name` per item, for readable expectations. */
export const summary = (diff: { items: DiffItem[] } | DiffItem[]): string[] =>
  (Array.isArray(diff) ? diff : diff.items).map((i) => `${i.kind}:${i.change}:${i.name}`);

export function col(name: string, dataType = 'text', overrides: Partial<ColumnDef> = {}): ColumnDef {
  const match = /^([a-z ]+)(?:\((\d+)(?:,(\d+))?\))?/i.exec(dataType);
  return {
    name,
    ordinal: 0,
    dataType,
    baseType: (match?.[1] ?? dataType).trim().toLowerCase(),
    length: match?.[2] !== undefined && match[3] === undefined ? Number(match[2]) : null,
    precision: match?.[3] !== undefined ? Number(match[2]) : null,
    scale: match?.[3] !== undefined ? Number(match[3]) : null,
    nullable: true,
    default: null,
    autoIncrement: false,
    identity: null,
    generated: null,
    comment: null,
    collation: null,
    enumValues: null,
    isPrimaryKey: false,
    foreignKey: null,
    ...overrides,
  };
}

export const tableRef = (
  name: string,
  schema: string | null = 'public',
  kind: ObjectRef['kind'] = 'table',
) => ({
  connectionId: '',
  database: null,
  schema,
  name,
  kind,
});

export function table(
  name: string,
  columns: ColumnDef[],
  overrides: Partial<TableStructure> & { schema?: string | null } = {},
): TableStructure {
  const { schema = 'public', ...rest } = overrides;
  return {
    ref: tableRef(name, schema),
    columns: columns.map((c, i) => ({ ...c, ordinal: i + 1 })),
    primaryKey: null,
    indexes: [],
    foreignKeys: [],
    referencedBy: [],
    checks: [],
    uniques: [],
    triggers: [],
    comment: null,
    info: {},
    definition: null,
    ...rest,
  };
}

export function scope(
  schema: string | null,
  parts: Partial<Omit<ScopeModel, 'scope'>> = {},
  engine: EngineId = 'postgres',
): ScopeModel {
  return {
    engine,
    scope: { database: null, schema },
    tables: [],
    triggers: [],
    views: [],
    routines: [],
    sequences: [],
    enums: [],
    warnings: [],
    ...parts,
  };
}

/**
 * The fake dialect with readable structure DDL: one plain statement per change, no fake trailer, so ordering tests
 * read like the SQL a real dialect writes. `rebuild` makes every ALTER a SQLite-style rebuild with its own
 * transaction control.
 */
export function readableDialect(options: { rebuild?: boolean } = {}): Dialect {
  const base = createFakeDialect();
  const name = (ref: { schema: string | null; name: string }) =>
    base.qualify({ ...tableRef(ref.name, ref.schema) });
  const KIND: Partial<Record<ObjectKind, string>> = {
    materializedView: 'MATERIALIZED VIEW',
    function: 'FUNCTION',
    procedure: 'PROCEDURE',
  };
  const change = (table: string, c: TableChange): string => {
    switch (c.kind) {
      case 'addColumn':
        return `ALTER TABLE ${table} ADD COLUMN ${base.quoteIdentifier(c.column.name)} ${c.column.dataType}`;
      case 'alterColumn':
        return `ALTER TABLE ${table} ALTER COLUMN ${base.quoteIdentifier(c.name)} TYPE ${c.column.dataType}`;
      case 'dropColumn':
        return `ALTER TABLE ${table} DROP COLUMN ${base.quoteIdentifier(c.name)}`;
      case 'addForeignKey':
        return `ALTER TABLE ${table} ADD CONSTRAINT ${base.quoteIdentifier(c.foreignKey.name ?? '')} FOREIGN KEY`;
      case 'dropForeignKey':
        return `ALTER TABLE ${table} DROP CONSTRAINT ${base.quoteIdentifier(c.name)}`;
      default:
        return `ALTER TABLE ${table} ${c.kind}`;
    }
  };
  return {
    ...base,
    structure(op: StructureOperation) {
      switch (op.kind) {
        case 'createTable': {
          const keys = op.table.foreignKeys.map((fk) => `, FOREIGN KEY ${fk.name ?? ''}`).join('');
          return {
            statements: [`CREATE TABLE ${name(op.table)} (…${keys})`],
            warnings: [],
            transactional: true,
          };
        }
        case 'alterTable': {
          const table = name(op.ref);
          const statements = op.changes.map((c) => change(table, c));
          return options.rebuild
            ? {
                statements: [
                  'PRAGMA foreign_keys = OFF',
                  `CREATE TABLE ${table}_new (…)`,
                  ...statements,
                  'PRAGMA foreign_keys = ON',
                ],
                warnings: [],
                transactional: false,
              }
            : { statements, warnings: [], transactional: true };
        }
        case 'dropObject': {
          const kind = KIND[op.ref.kind] ?? op.ref.kind.toUpperCase();
          return { statements: [`DROP ${kind} ${name(op.ref)}`], warnings: [], transactional: true };
        }
        case 'renameObject':
          return {
            statements: [`ALTER TABLE ${name(op.ref)} RENAME TO ${base.quoteIdentifier(op.newName)}`],
            warnings: [],
            transactional: true,
          };
        default:
          return base.structure(op, null);
      }
    },
  };
}

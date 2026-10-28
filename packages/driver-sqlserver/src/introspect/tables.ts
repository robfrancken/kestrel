import type {
  CellValue,
  ColumnDef,
  FkAction,
  ForeignKeyDef,
  IndexDef,
  ObjectKind,
  TableStructure,
  TriggerDef,
} from '@suite/contracts';

import { DEFAULT_CONSTRAINT_INFO } from '../dialect';
import { qualify } from '../dialect/quote';
import { flag, number, objectFilter, text, textOrNull, type Row } from './catalog';

// Tables and views as TableStructure (WP 5.3 plan §2.13): six queries, the same for one table or a whole schema, so
// `table()` and `tables()` (the bulkTables group) read alike. Each row carries its object's id; rows are grouped by it.

type Query = (sql: string, params: readonly CellValue[]) => Promise<Row[]>;

/** The SQL text of the queries, for one catalog (`sys.` or `[db].sys.`) and one filter on `o` and `s`. */
function queries(c: string, where: string) {
  const objects = `${c}objects o JOIN ${c}schemas s ON s.schema_id = o.schema_id`;
  const description = (alias: string, major: string, minor: string) =>
    `LEFT JOIN ${c}extended_properties ${alias} ON ${alias}.class = 1 AND ${alias}.major_id = ${major} AND ${alias}.minor_id = ${minor} AND ${alias}.name = N'MS_Description'`;
  return {
    objects:
      `SELECT o.object_id, s.name AS schema_name, o.name, o.type, ep.value AS comment, o.create_date, o.modify_date, sm.definition,` +
      ` (SELECT SUM(p.rows) FROM ${c}partitions p WHERE p.object_id = o.object_id AND p.index_id IN (0, 1)) AS row_estimate` +
      ` FROM ${objects} ${description('ep', 'o.object_id', '0')} LEFT JOIN ${c}sql_modules sm ON sm.object_id = o.object_id` +
      ` WHERE ${where} ORDER BY s.name, o.name`,
    columns:
      `SELECT c.object_id, c.column_id, c.name, t.name AS type_name, ts.name AS type_schema, bt.name AS base_type,` +
      ` t.is_user_defined, c.max_length, c.precision, c.scale, c.is_nullable, c.is_identity, c.collation_name,` +
      ` dc.name AS default_name, dc.definition AS default_definition, cc.definition AS computed, cc.is_persisted,` +
      ` ep.value AS comment FROM ${objects} JOIN ${c}columns c ON c.object_id = o.object_id` +
      ` JOIN ${c}types t ON t.user_type_id = c.user_type_id JOIN ${c}schemas ts ON ts.schema_id = t.schema_id` +
      ` LEFT JOIN ${c}types bt ON bt.user_type_id = t.system_type_id` +
      ` LEFT JOIN ${c}default_constraints dc ON dc.object_id = c.default_object_id` +
      ` LEFT JOIN ${c}computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id` +
      ` ${description('ep', 'c.object_id', 'c.column_id')} WHERE ${where} ORDER BY c.object_id, c.column_id`,
    indexes:
      `SELECT i.object_id, i.name, i.is_unique, i.is_primary_key, i.is_unique_constraint, i.type_desc, i.filter_definition,` +
      ` col.name AS column_name, ic.is_descending_key FROM ${objects} JOIN ${c}indexes i ON i.object_id = o.object_id` +
      ` JOIN ${c}index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0` +
      ` JOIN ${c}columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id` +
      ` WHERE i.name IS NOT NULL AND ${where} ORDER BY i.object_id, i.name, ic.key_ordinal`,
    checks:
      `SELECT k.parent_object_id AS object_id, k.name, k.definition FROM ${objects}` +
      ` JOIN ${c}check_constraints k ON k.parent_object_id = o.object_id WHERE ${where} ORDER BY k.name`,
    triggers:
      `SELECT tr.parent_id AS object_id, tr.name, tr.is_disabled, tr.is_instead_of_trigger, te.type_desc AS event, sm.definition` +
      ` FROM ${objects} JOIN ${c}triggers tr ON tr.parent_id = o.object_id JOIN ${c}trigger_events te ON te.object_id = tr.object_id` +
      ` LEFT JOIN ${c}sql_modules sm ON sm.object_id = tr.object_id WHERE ${where} ORDER BY tr.name, te.type_desc`,
  };
}

/** Both ends of every foreign key that starts or ends at a matching object: its keys and its referencedBy. */
function foreignKeysSql(c: string, parent: string, referenced: string): string {
  return (
    `SELECT fk.object_id AS fk_id, po.object_id AS parent_id, ro.object_id AS referenced_id, fk.name,` +
    ` fk.delete_referential_action_desc AS on_delete, fk.update_referential_action_desc AS on_update,` +
    ` ps.name AS parent_schema, po.name AS parent_table, pc.name AS column_name,` +
    ` rs.name AS referenced_schema, ro.name AS referenced_table, rc.name AS referenced_column` +
    ` FROM ${c}foreign_keys fk JOIN ${c}foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id` +
    ` JOIN ${c}objects po ON po.object_id = fk.parent_object_id JOIN ${c}schemas ps ON ps.schema_id = po.schema_id` +
    ` JOIN ${c}columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id` +
    ` JOIN ${c}objects ro ON ro.object_id = fk.referenced_object_id JOIN ${c}schemas rs ON rs.schema_id = ro.schema_id` +
    ` JOIN ${c}columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id` +
    ` WHERE (${parent}) OR (${referenced}) ORDER BY fk.name, fkc.constraint_column_id`
  );
}

const ACTIONS: Record<string, FkAction> = {
  NO_ACTION: 'noAction',
  CASCADE: 'cascade',
  SET_NULL: 'setNull',
  SET_DEFAULT: 'setDefault',
};

/**
 * The declared type as T-SQL writes it: lengths in characters (`max` for -1), precision and scale where they belong. A
 * user-defined type is `[schema].[name]`: anyone who can CREATE TYPE names it, and the dialect writes it into SQL.
 */
function declaredType(row: Row): string {
  const name = text(row['type_name']);
  if (flag(row['is_user_defined']))
    return qualify({ database: null, schema: text(row['type_schema']), name });
  const length = number(row['max_length']) ?? 0;
  switch (name) {
    case 'nvarchar':
    case 'nchar':
      return `${name}(${length === -1 ? 'max' : length / 2})`;
    case 'varchar':
    case 'char':
    case 'varbinary':
    case 'binary':
      return `${name}(${length === -1 ? 'max' : length})`;
    case 'decimal':
    case 'numeric':
      return `${name}(${number(row['precision'])},${number(row['scale'])})`;
    case 'datetime2':
    case 'time':
    case 'datetimeoffset':
      return `${name}(${number(row['scale'])})`;
    default:
      return name;
  }
}

function columnOf(row: Row): ColumnDef {
  // A user-defined alias type's size is its base type's: `varchar` for one FROM varchar(20).
  const type = text(row['base_type']) || text(row['type_name']);
  const length = number(row['max_length']);
  const characters = /^(n?(var)?char|(var)?binary)$/.test(type) && length !== null && length !== -1;
  const computed = textOrNull(row['computed']);
  const identity = flag(row['is_identity']);
  return {
    name: text(row['name']),
    ordinal: number(row['column_id']) ?? 0,
    dataType: declaredType(row),
    baseType: type,
    length: characters ? (type.startsWith('n') ? length / 2 : length) : null,
    precision: /^(decimal|numeric)$/.test(type) ? number(row['precision']) : null,
    scale: /^(decimal|numeric|datetime2|time|datetimeoffset)$/.test(type) ? number(row['scale']) : null,
    nullable: flag(row['is_nullable']),
    default: textOrNull(row['default_definition']),
    autoIncrement: identity,
    // An identity takes a value from IDENTITY_INSERT, as a by-default identity does.
    identity: identity ? 'byDefault' : null,
    generated: computed === null ? null : { expression: computed, stored: flag(row['is_persisted']) },
    comment: textOrNull(row['comment']),
    collation: textOrNull(row['collation_name']),
    enumValues: null,
    isPrimaryKey: false,
    foreignKey: null,
  };
}

const KINDS: Record<string, ObjectKind> = { U: 'table', V: 'view' };
const dateText = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : null);

/** Groups rows by their `object_id`. */
function byObject(rows: Row[], key = 'object_id'): Map<number, Row[]> {
  const groups = new Map<number, Row[]>();
  for (const row of rows) {
    const id = number(row[key]) ?? 0;
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  return groups;
}

/** The tables and views matching `target`, in the catalog `c` of `database`, each as `table()` returns it. */
export async function readTables(
  query: Query,
  c: string,
  database: string | null,
  target: { schema: string | null; name?: string },
): Promise<TableStructure[]> {
  const filter = objectFilter(target);
  const sql = queries(c, filter.sql);
  const run = (text: string) => query(text, filter.params);
  const parent = objectFilter(target, 'po', 'ps');
  const referenced = objectFilter(target, 'ro', 'rs');
  const [objects, columns, indexes, checks, triggers, keys] = [
    await run(sql.objects),
    await run(sql.columns),
    await run(sql.indexes),
    await run(sql.checks),
    await run(sql.triggers),
    await query(foreignKeysSql(c, parent.sql, referenced.sql), [...parent.params, ...referenced.params]),
  ];
  const columnsOf = byObject(columns);
  const indexesOf = byObject(indexes);
  const checksOf = byObject(checks);
  const triggersOf = byObject(triggers);
  const keysOf = byObject(keys, 'parent_id');
  const referencedOf = byObject(keys, 'referenced_id');

  return objects.map((object): TableStructure => {
    const id = number(object['object_id']) ?? 0;
    const cols = (columnsOf.get(id) ?? []).map(columnOf);
    const info: Record<string, string> = {};
    for (const row of columnsOf.get(id) ?? []) {
      const name = textOrNull(row['default_name']);
      if (name !== null) info[DEFAULT_CONSTRAINT_INFO(text(row['name']))] = name;
    }
    const created = dateText(object['create_date']);
    const modified = dateText(object['modify_date']);
    const rows = number(object['row_estimate']);
    if (created) info['Created'] = created;
    if (modified) info['Modified'] = modified;
    if (rows !== null) info['Rows (estimate)'] = String(rows);

    const indexDefs = new Map<string, IndexDef>();
    for (const row of indexesOf.get(id) ?? []) {
      const name = text(row['name']);
      const index = indexDefs.get(name) ?? {
        name,
        columns: [],
        unique: flag(row['is_unique']),
        primary: flag(row['is_primary_key']),
        method: text(row['type_desc']).toLowerCase() || null,
        where: textOrNull(row['filter_definition']),
      };
      index.columns.push({
        name: text(row['column_name']),
        expression: null,
        order: flag(row['is_descending_key']) ? 'desc' : 'asc',
      });
      indexDefs.set(name, index);
    }
    const primary = [...indexDefs.values()].find((index) => index.primary);
    const uniqueNames = new Set(
      (indexesOf.get(id) ?? [])
        .filter((row) => flag(row['is_unique_constraint']))
        .map((row) => text(row['name'])),
    );

    const foreignKeys = new Map<string, ForeignKeyDef>();
    for (const row of keysOf.get(id) ?? []) {
      const name = text(row['name']);
      const key = foreignKeys.get(name) ?? {
        name,
        columns: [],
        referencedSchema: textOrNull(row['referenced_schema']),
        referencedTable: text(row['referenced_table']),
        referencedColumns: [],
        onDelete: ACTIONS[text(row['on_delete'])] ?? 'noAction',
        onUpdate: ACTIONS[text(row['on_update'])] ?? 'noAction',
      };
      key.columns.push(text(row['column_name']));
      key.referencedColumns.push(text(row['referenced_column']));
      foreignKeys.set(name, key);
    }
    const referencedBy = new Map<string, TableStructure['referencedBy'][number]>();
    for (const row of referencedOf.get(id) ?? []) {
      const name = text(row['name']);
      const by = referencedBy.get(name) ?? {
        schema: textOrNull(row['parent_schema']),
        table: text(row['parent_table']),
        name,
        columns: [],
      };
      by.columns.push(text(row['column_name']));
      referencedBy.set(name, by);
    }

    const triggerDefs = new Map<string, TriggerDef>();
    for (const row of triggersOf.get(id) ?? []) {
      const name = text(row['name']);
      const trigger = triggerDefs.get(name) ?? {
        name,
        timing: flag(row['is_instead_of_trigger']) ? 'INSTEAD OF' : 'AFTER',
        events: [],
        definition: text(row['definition']),
        enabled: !flag(row['is_disabled']),
      };
      trigger.events.push(text(row['event']));
      triggerDefs.set(name, trigger);
    }

    for (const column of cols) {
      column.isPrimaryKey = primary?.columns.some((c) => c.name === column.name) ?? false;
      const single = [...foreignKeys.values()].find(
        (key) => key.columns.length === 1 && key.columns[0] === column.name,
      );
      if (single)
        column.foreignKey = {
          schema: single.referencedSchema,
          table: single.referencedTable,
          column: single.referencedColumns[0] ?? '',
        };
    }
    const kind = KINDS[text(object['type']).trim()] ?? 'table';
    return {
      ref: {
        connectionId: '',
        database,
        schema: textOrNull(object['schema_name']),
        name: text(object['name']),
        kind,
      },
      columns: cols,
      primaryKey: primary ? primary.columns.map((c) => c.name ?? '') : null,
      indexes: [...indexDefs.values()],
      foreignKeys: [...foreignKeys.values()],
      referencedBy: [...referencedBy.values()],
      checks: (checksOf.get(id) ?? []).map((row) => ({
        name: text(row['name']),
        expression: text(row['definition']),
      })),
      uniques: [...indexDefs.values()]
        .filter((index) => uniqueNames.has(index.name))
        .map((index) => ({ name: index.name, columns: index.columns.map((c) => c.name ?? '') })),
      triggers: [...triggerDefs.values()],
      comment: textOrNull(object['comment']),
      info,
      definition: kind === 'view' ? textOrNull(object['definition']) : null,
    };
  });
}

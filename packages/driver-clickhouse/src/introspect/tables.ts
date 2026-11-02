import { suiteError, type TableStructure } from '@suite/contracts';
import type { IntrospectOptions } from '@suite/driver-api';

import { text, type Catalog, type Row } from './run';
import { structureOf } from './table';

// Tables in bulk (plan §2.14, WP 5.12's bulkTables): three statements for a whole database however many tables it
// holds, or for one table, filtered by `{name:String}`: system.tables, system.columns and
// system.data_skipping_indices.

const filter = (one: boolean, column: string) =>
  ` WHERE database = {db:String}${one ? ` AND ${column} = {name:String}` : ''}`;

const tablesSql = (one: boolean) =>
  'SELECT name, engine, engine_full, sorting_key, primary_key, partition_key, sampling_key, comment, total_rows, ' +
  `total_bytes, metadata_modification_time, as_select, create_table_query FROM system.tables${filter(one, 'name')}` +
  ' AND NOT is_temporary ORDER BY name';
const columnsSql = (one: boolean) =>
  'SELECT table, name, type, default_kind, default_expression, comment, is_in_primary_key, position ' +
  `FROM system.columns${filter(one, 'table')} ORDER BY table, position`;
const indicesSql = (one: boolean) =>
  `SELECT table, name, type, expr, granularity FROM system.data_skipping_indices${filter(one, 'table')} ORDER BY table, name`;

const byTable = (rows: Row[]): Map<string, Row[]> => {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const name = text(row.table);
    const rows = grouped.get(name);
    if (rows) rows.push(row);
    else grouped.set(name, [row]);
  }
  return grouped;
};

export async function tablesOf(
  catalog: Catalog,
  database: string,
  name: string | null,
  opts?: IntrospectOptions,
): Promise<TableStructure[]> {
  const one = name !== null;
  const params: Record<string, string> = one ? { db: database, name } : { db: database };
  const tables = await catalog(tablesSql(one), params, opts);
  const columns = byTable(await catalog(columnsSql(one), params, opts));
  const indices = byTable(await catalog(indicesSql(one), params, opts));
  return tables.map((table) =>
    structureOf(database, table, columns.get(text(table.name)) ?? [], indices.get(text(table.name)) ?? []),
  );
}

export async function tableOf(
  catalog: Catalog,
  database: string,
  name: string,
  opts?: IntrospectOptions,
): Promise<TableStructure> {
  const [structure] = await tablesOf(catalog, database, name, opts);
  if (structure === undefined) throw suiteError('NOT_FOUND', `There is no table ${name} in ${database}.`);
  return structure;
}

import type { TableStructure } from '@suite/contracts';

import type { Flavor } from '../flavor';
import { lit, otherDatabase, queryText, str, type CatalogSession, type TextRow } from './catalog';
import { byTable, filter, mapGroups, type Target } from './grouped';

// A table's incoming foreign keys (WP 1.2 item 9), for one table or (WP 5.12) every table of a database at once.

export type ReferencedBy = TableStructure['referencedBy'];

function groupReferences(database: string, rows: TextRow[]): ReferencedBy {
  const refs = new Map<string, ReferencedBy[number]>();
  for (const [schema, name, constraint, column] of rows) {
    const id = `${str(schema)}\0${str(name)}\0${str(constraint)}`;
    let ref = refs.get(id);
    if (!ref) {
      ref = {
        schema: otherDatabase(database, schema ?? null),
        table: str(name),
        name: str(constraint),
        columns: [],
      };
      refs.set(id, ref);
    }
    ref.columns.push(str(column));
  }
  return [...refs.values()];
}

/** Names InnoDB's own catalogs store unchanged (they use filename encoding, e.g. `$` → @0024). */
const PLAIN_NAME = /^[A-Za-z0-9_]+$/;

/** The incoming keys of each table, by its name. */
export type ReferencesOf = (table: string) => ReferencedBy;

/**
 * MariaDB: information_schema finds incoming keys by opening every table, which takes seconds on 10,000 tables.
 * InnoDB's foreign-key catalog is indexed on the referenced name, so it is asked first. It is skipped (null) for
 * names that need decoding, without the PROCESS privilege, or when it lists a name it can't decode. InnoDB compares
 * names without case, so they are looked up that way.
 */
async function innodbReferencedBy(session: CatalogSession, target: Target): Promise<ReferencesOf | null> {
  const { database, table } = target;
  if (!PLAIN_NAME.test(database) || (table !== null && !PLAIN_NAME.test(table))) return null;
  // Two queries joined here: a join of the two views costs ten times as much.
  let keys: TextRow[];
  let columns: TextRow[];
  try {
    keys = await queryText(
      session,
      'SELECT REF_NAME, ID, FOR_NAME FROM information_schema.INNODB_SYS_FOREIGN WHERE ' +
        (table === null
          ? `SUBSTRING_INDEX(REF_NAME, '/', 1) = ${lit(database)}`
          : `REF_NAME = ${lit(`${database}/${table}`)}`) +
        ' ORDER BY FOR_NAME, ID',
    );
    if (keys.length === 0) return () => [];
    columns = await queryText(
      session,
      'SELECT ID, FOR_COL_NAME FROM information_schema.INNODB_SYS_FOREIGN_COLS ' +
        `WHERE ID IN (${keys.map(([, id]) => lit(str(id))).join(', ')}) ORDER BY ID, POS`,
    );
  } catch {
    return null;
  }
  const split = (value: string | null | undefined): [string, string] | null => {
    const parts = str(value).split('/');
    return parts.length === 2 && parts.every((p) => PLAIN_NAME.test(p)) ? (parts as [string, string]) : null;
  };
  const columnsOf = new Map<string, string[]>();
  for (const [id, column] of columns)
    columnsOf.set(str(id), [...(columnsOf.get(str(id)) ?? []), str(column)]);
  const decoded: TextRow[] = [];
  for (const [refName, id, forName] of keys) {
    const to = split(refName);
    const from = split(forName);
    const constraint = split(id);
    if (!to || !from || !constraint) return null;
    for (const column of columnsOf.get(str(id)) ?? [])
      decoded.push([to[1].toLowerCase(), from[0], from[1], constraint[1], column]);
  }
  const references = mapGroups(byTable(decoded), (rows) => groupReferences(database, rows));
  return (name) => references.get(name.toLowerCase()) ?? [];
}

export async function readReferencedBy(
  session: CatalogSession,
  flavor: Flavor,
  target: Target,
): Promise<ReferencesOf> {
  const referenced = (schemaColumn: string) => filter(target, schemaColumn, 'REFERENCED_TABLE_NAME');
  if (flavor === 'mariadb') {
    const fast = await innodbReferencedBy(session, target);
    if (fast) return fast;
  } else {
    // MySQL's data dictionary finds incoming keys by referenced table quickly in REFERENTIAL_CONSTRAINTS, but not
    // in KEY_COLUMN_USAGE (~100 ms on 10,000 tables), so the columns are only read when there are any.
    const [any] = await queryText(
      session,
      'SELECT 1 FROM information_schema.REFERENTIAL_CONSTRAINTS ' +
        `WHERE ${referenced('UNIQUE_CONSTRAINT_SCHEMA')} LIMIT 1`,
    );
    if (!any) return () => [];
  }
  const rows = await queryText(
    session,
    'SELECT REFERENCED_TABLE_NAME, TABLE_SCHEMA, TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME ' +
      `FROM information_schema.KEY_COLUMN_USAGE WHERE ${referenced('REFERENCED_TABLE_SCHEMA')} ` +
      'ORDER BY TABLE_SCHEMA, TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION',
  );
  const references = mapGroups(byTable(rows), (table) => groupReferences(target.database, table));
  return (name) => references.get(name) ?? [];
}

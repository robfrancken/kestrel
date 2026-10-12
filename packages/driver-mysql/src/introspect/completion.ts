import type { CompletionSchema, ObjectKind } from '@suite/contracts';

import type { MysqlSession } from '../session';
import { lit, queryText, str, SYSTEM_DATABASES } from './catalog';
import { BUILTIN_FUNCTIONS } from './functions';

// `completion()` (WP 1.2 item 9). Databases play the part of schemas: tables and columns of the current database,
// table names only for the other user databases. The payload is capped at about 5 MB, other databases going first.

const MAX_PAYLOAD = 5_000_000;

const kindOf = (type: string | null): ObjectKind | null =>
  type === 'BASE TABLE' || type === 'SYSTEM VERSIONED' ? 'table' : type?.includes('VIEW') ? 'view' : null;

export async function readCompletion(session: MysqlSession, database: string): Promise<CompletionSchema> {
  const db = lit(database);
  const databases = (
    await queryText(session, 'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME')
  ).map((row) => str(row[0]));

  const columns = new Map<string, { name: string; dataType: string }[]>();
  for (const [table, name, type] of await queryText(
    session,
    'SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS ' +
      `WHERE TABLE_SCHEMA = ${db} ORDER BY TABLE_NAME, ORDINAL_POSITION`,
  )) {
    const list = columns.get(str(table)) ?? [];
    list.push({ name: str(name), dataType: str(type) });
    columns.set(str(table), list);
  }

  let size = 0;
  let truncated = false;
  const tables: CompletionSchema['tables'] = [];
  for (const [name, type] of await queryText(
    session,
    `SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${db} ORDER BY TABLE_NAME`,
  )) {
    const kind = kindOf(type ?? null);
    if (!kind) continue;
    const cols = columns.get(str(name)) ?? [];
    size += str(name).length + cols.reduce((n, c) => n + c.name.length + c.dataType.length + 32, 48);
    if (size > MAX_PAYLOAD) {
      truncated = true;
      tables.push({ schema: database, name: str(name), kind, columns: null });
    } else tables.push({ schema: database, name: str(name), kind, columns: cols });
  }

  const routines = await queryText(
    session,
    `SELECT ROUTINE_NAME FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ${db} ` +
      "AND ROUTINE_TYPE = 'FUNCTION' ORDER BY ROUTINE_NAME",
  );
  // The database's own functions, then the built-ins (#71), which have no schema.
  const functions: CompletionSchema['functions'] = [
    ...routines.map(([name]) => ({ schema: database, name: str(name), signature: null })),
    ...BUILTIN_FUNCTIONS.map((name) => ({ schema: null, name, signature: null })),
  ];

  const others = databases.filter((d) => d !== database && !SYSTEM_DATABASES.has(d.toLowerCase()));
  if (others.length > 0 && size <= MAX_PAYLOAD) {
    for (const [schema, name, type] of await queryText(
      session,
      'SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES ' +
        `WHERE TABLE_SCHEMA IN (${others.map(lit).join(', ')}) ORDER BY TABLE_SCHEMA, TABLE_NAME`,
    )) {
      const kind = kindOf(type ?? null);
      if (!kind) continue;
      size += str(schema).length + str(name).length + 48;
      if (size > MAX_PAYLOAD) {
        truncated = true;
        break;
      }
      tables.push({ schema: str(schema), name: str(name), kind, columns: null });
    }
  } else if (others.length > 0) truncated = true;

  return { defaultSchema: database, schemas: databases, tables, functions, truncated };
}

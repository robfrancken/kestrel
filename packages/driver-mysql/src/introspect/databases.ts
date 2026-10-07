import type { SchemaNode } from '@suite/contracts';

import type { MysqlSession } from '../session';
import { queryText, refIn, str, SYSTEM_DATABASES } from './catalog';

// Databases (WP 1.2 item 9). MySQL has no schemas inside a database; the tree's top level is the databases, with
// mysql, sys, performance_schema and information_schema marked as system databases.

export async function listDatabases(session: MysqlSession): Promise<string[]> {
  const rows = await queryText(
    session,
    'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME',
  );
  return rows.map((row) => str(row[0]));
}

export async function databaseNodes(session: MysqlSession): Promise<SchemaNode[]> {
  return (await listDatabases(session)).map((name) => ({
    ref: { ...refIn(name, name, 'database'), database: null },
    isSystem: SYSTEM_DATABASES.has(name.toLowerCase()),
  }));
}

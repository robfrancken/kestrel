import type { ObjectKind, SchemaNode } from '@suite/contracts';

import type { MysqlSession } from '../session';
import { lit, num, queryText, refIn, str, SYSTEM_DATABASES } from './catalog';

// The objects of one database (WP 1.2 item 9): tables and views from TABLES (MariaDB sequences too, as TABLE_TYPE
// 'SEQUENCE'), functions and procedures from ROUTINES, triggers from TRIGGERS. One set-based query per family.

const TABLE_KINDS: Record<string, ObjectKind> = {
  'BASE TABLE': 'table',
  'SYSTEM VERSIONED': 'table', // MariaDB system-versioned tables
  VIEW: 'view',
  'SYSTEM VIEW': 'view',
  SEQUENCE: 'sequence',
};

const ALL: ObjectKind[] = ['table', 'view', 'sequence', 'function', 'procedure', 'trigger'];

export async function listObjects(
  session: MysqlSession,
  database: string,
  kinds: ObjectKind[] = ALL,
): Promise<SchemaNode[]> {
  const wanted = new Set(kinds);
  const isSystem = SYSTEM_DATABASES.has(database.toLowerCase());
  const nodes: SchemaNode[] = [];
  const db = lit(database);

  if (wanted.has('table') || wanted.has('view') || wanted.has('sequence')) {
    // No row counts or sizes: reading them makes the server open (MariaDB) or re-measure (MySQL, once a day) every
    // table, which takes tens of seconds on 10,000 tables; estimateCount() gives one table's count. MariaDB opens
    // every table for TABLE_COMMENT too, so comments come from MySQL's data dictionary only.
    const comment = session.server.flavor === 'mysql' ? 'TABLE_COMMENT' : 'NULL';
    const rows = await queryText(
      session,
      `SELECT TABLE_NAME, TABLE_TYPE, ${comment} FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${db}`,
    );
    for (const [name, type, text] of rows) {
      const kind = TABLE_KINDS[str(type)];
      if (!kind || !wanted.has(kind)) continue;
      const node: SchemaNode = { ref: refIn(database, str(name), kind) };
      if (kind === 'table' && text) node.comment = text;
      if (isSystem) node.isSystem = true;
      nodes.push(node);
    }
  }

  if (wanted.has('function') || wanted.has('procedure')) {
    const rows = await queryText(
      session,
      'SELECT ROUTINE_NAME, ROUTINE_TYPE, ROUTINE_COMMENT FROM information_schema.ROUTINES ' +
        `WHERE ROUTINE_SCHEMA = ${db} AND ROUTINE_TYPE IN ('FUNCTION', 'PROCEDURE')`,
    );
    for (const [name, type, comment] of rows) {
      const kind: ObjectKind = str(type) === 'FUNCTION' ? 'function' : 'procedure';
      if (!wanted.has(kind)) continue;
      const node: SchemaNode = { ref: refIn(database, str(name), kind) };
      if (comment) node.comment = comment;
      if (isSystem) node.isSystem = true;
      nodes.push(node);
    }
  }

  if (wanted.has('trigger')) {
    const rows = await queryText(
      session,
      `SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ${db}`,
    );
    for (const [name] of rows) {
      const node: SchemaNode = { ref: refIn(database, str(name), 'trigger') };
      if (isSystem) node.isSystem = true;
      nodes.push(node);
    }
  }

  const order = (n: SchemaNode) => ALL.indexOf(n.ref.kind);
  return nodes.sort(
    (a, b) => order(a) - order(b) || (a.ref.name < b.ref.name ? -1 : a.ref.name > b.ref.name ? 1 : 0),
  );
}

/** TABLE_ROWS: InnoDB's estimate; null for views and unknown objects. */
export async function estimateRows(
  session: MysqlSession,
  database: string,
  name: string,
): Promise<number | null> {
  const [row] = await queryText(
    session,
    `SELECT TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${lit(database)} AND TABLE_NAME = ${lit(name)}`,
  );
  return num(row?.[0]);
}

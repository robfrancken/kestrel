import type { ObjectKind, ObjectRef } from '@suite/contracts';

import {
  checkDatabase,
  notFound,
  qualifiedName,
  quoteIdent,
  type Catalog,
} from '#driver-postgres/introspect/catalog';
import type { CatalogSql } from '#driver-postgres/introspect/sql';
import { findRelation } from '#driver-postgres/introspect/table';

// `ddl()` on CockroachDB (WP 5.6 plan §2.2, Task 4.2): exactly as CockroachDB writes it, from SHOW CREATE, for the
// kinds it has one for. Indexes, types, schemas and databases keep Postgres's DDL. Every name is quoted.

/** The SHOW CREATE keyword of each kind CockroachDB writes the DDL of. */
const SHOW_CREATE: Partial<Record<ObjectKind, string>> = {
  table: 'TABLE',
  view: 'VIEW',
  materializedView: 'VIEW',
  sequence: 'SEQUENCE',
  function: 'FUNCTION',
  procedure: 'PROCEDURE',
  trigger: 'TRIGGER',
};

/** Whether CockroachDB writes the DDL of `kind` itself. */
export const showsCreate = (kind: ObjectKind): boolean => SHOW_CREATE[kind] !== undefined;

/** The `create_statement` cells of `SHOW CREATE <what>`: `what` is a keyword and quoted names. */
export async function showCreate(catalog: Catalog, what: string): Promise<string[]> {
  const rows = await catalog.rows<{ create_statement: string }>(
    `SELECT create_statement FROM [SHOW CREATE ${what}]`,
  );
  return rows.map((row) => row.create_statement);
}

/** A trigger's statement, on its table. */
export const triggerOn = (name: string, schema: string | null, table: string): string =>
  `TRIGGER ${quoteIdent(name)} ON ${qualifiedName(schema, table)}`;

/** The DDL of an object whose kind `showsCreate`; a function's overloads all come back, one after another. */
export async function cockroachDdl(catalog: Catalog, sql: CatalogSql, target: ObjectRef): Promise<string> {
  checkDatabase(catalog, target.database);
  if (target.kind === 'trigger') {
    const rows = await catalog.rows<{ enabled: boolean; schema: string; table: string; name: string }>(
      sql.DDL_TRIGGER,
      [target.schema, target.name, target.signature ?? null],
    );
    if (rows.length === 0) throw notFound(target, 'trigger');
    const parts: string[] = [];
    for (const row of rows) {
      parts.push(...(await showCreate(catalog, triggerOn(row.name, row.schema, row.table))));
      if (!row.enabled)
        parts.push(
          `ALTER TABLE ${qualifiedName(row.schema, row.table)} DISABLE TRIGGER ${quoteIdent(row.name)};`,
        );
    }
    return parts.join('\n\n');
  }
  const keyword = SHOW_CREATE[target.kind];
  // A relation is found first, so one that isn't there is NOT_FOUND rather than the server's error.
  const name = keyword === 'TABLE' || keyword === 'VIEW' ? await findRelation(catalog, sql, target) : target;
  const statements = await showCreate(catalog, `${keyword ?? ''} ${qualifiedName(name.schema, name.name)}`);
  if (statements.length === 0) throw notFound(target, target.kind);
  return statements.join('\n\n');
}

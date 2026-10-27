import {
  DatabaseProjectSectionSchema,
  SNAPSHOT_TABLES_MAX,
  suiteError,
  type ConnectionConfig,
  type DatabaseMasking,
} from '@suite/contracts';

import type { CoreServices } from '#core/services';
import { reads, type BuildContext } from '../engines';
import type { SourceTable } from './rules';

// What a clone reads of its source (capture and snapshot design §13.1 and §13.3, WP 13.19c): the chosen tables'
// columns, their types and whether they take NULL, from information_schema through checkAppReads, with every name the
// action gave checked against them before any SQL is built from it; and the masking rules of the Projects the source
// connection is linked to (the project file's `database.masking`, which `database` owns).

const text = (value: unknown): string => (typeof value === 'string' ? value : String(value));
const truthy = (value: unknown): boolean => value === true || value === 1 || value === '1' || value === 't';

/** The base tables `tables` names (every one of the source's when absent), in name order, or NOT_FOUND. */
export async function readSource(
  ctx: BuildContext,
  config: ConnectionConfig,
  database: string,
  tables: readonly string[] | undefined,
): Promise<SourceTable[]> {
  const rows = await reads(
    ctx,
    config,
    (read, session) => {
      const dialect = session.dialect();
      const pg = config.engine === 'postgres';
      const schema = pg ? 'current_schema()' : dialect.literal(database);
      const only =
        tables === undefined
          ? ''
          : ` AND c.table_name IN (${tables.map((name) => dialect.literal(name)).join(', ')})`;
      return read(
        [
          'SELECT c.table_schema, c.table_name, c.column_name,',
          // A Postgres domain, enum or extension type (citext) by its own name.
          pg
            ? "CASE WHEN c.data_type = 'USER-DEFINED' THEN c.udt_name ELSE c.data_type END,"
            : 'c.data_type,',
          "c.is_nullable = 'YES'",
          'FROM information_schema.columns c',
          'JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name',
          `WHERE t.table_type = 'BASE TABLE' AND c.table_schema = ${schema}${only}`,
          'ORDER BY c.table_name, c.ordinal_position',
        ].join(' '),
      );
    },
    database,
  );
  const found = new Map<string, SourceTable>();
  for (const [schema, table, column, type, nullable] of rows) {
    const name = text(table);
    let entry = found.get(name);
    if (!entry) found.set(name, (entry = { schema: text(schema), name, columns: [] }));
    entry.columns.push({ name: text(column), type: text(type), nullable: truthy(nullable) });
  }
  const missing = (tables ?? []).filter((name) => !found.has(name));
  if (missing.length > 0)
    throw suiteError(
      'NOT_FOUND',
      `${missing.join(', ')} ${missing.length === 1 ? 'isn’t a table' : 'aren’t tables'} of ${database}`,
    );
  if (found.size === 0) throw suiteError('NOT_FOUND', `${database} has no tables to clone`);
  if (found.size > SNAPSHOT_TABLES_MAX)
    throw suiteError('INVALID_INPUT', `A clone takes at most ${SNAPSHOT_TABLES_MAX} tables: choose some`);
  return [...found.values()];
}

/** The `database.masking` sections of the project files of the Projects `connectionId` is linked to. */
export function teamRules(services: Pick<CoreServices, 'store'>, connectionId: string): DatabaseMasking[] {
  const { store } = services;
  const projects = new Set(
    store.projectLinks.forTarget('database', 'connection', connectionId).map((link) => link.projectId),
  );
  return [...projects].flatMap((id) => {
    const file = store.projects.get(id)?.data.lastGoodFile;
    const section = DatabaseProjectSectionSchema.safeParse(file?.['database'] ?? {});
    return section.success && section.data.masking ? [section.data.masking] : [];
  });
}

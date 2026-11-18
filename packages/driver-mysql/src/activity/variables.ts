import type { ServerVariable } from '@suite/contracts';

import { queryText, type CatalogSession, type TextRow } from '../introspect/catalog';
import { bestEffort } from './best-effort';

// DriverDescriptor.serverVariables on MySQL and MariaDB (WP 5.10 plan §2.2). `variables`: MySQL reads the global
// values with where each came from (performance_schema.variables_info), falling back to SHOW GLOBAL VARIABLES without
// a source when the account may not read performance_schema or it is off; MariaDB reads SYSTEM_VARIABLES, with each
// value's origin and the server's description. `status`: SHOW GLOBAL STATUS. Neither engine says a value waits for a
// restart.

const MYSQL_VARIABLES_SQL = `SELECT g.VARIABLE_NAME, g.VARIABLE_VALUE, i.VARIABLE_SOURCE
FROM performance_schema.global_variables g
LEFT JOIN performance_schema.variables_info i ON i.VARIABLE_NAME = g.VARIABLE_NAME
ORDER BY g.VARIABLE_NAME`;

/** Session-only variables have no global value; they show the session's. */
const MARIADB_VARIABLES_SQL = `SELECT LOWER(VARIABLE_NAME), COALESCE(GLOBAL_VALUE, SESSION_VALUE), GLOBAL_VALUE_ORIGIN,
  VARIABLE_COMMENT
FROM information_schema.SYSTEM_VARIABLES
ORDER BY VARIABLE_NAME`;

const variable = ([name, value, source, description]: TextRow): ServerVariable => ({
  name: name ?? '',
  value: value ?? '',
  source: source ?? null,
  pendingRestart: null,
  description: description ?? null,
});

async function readVariables(session: CatalogSession): Promise<TextRow[]> {
  if (session.server.flavor === 'mariadb') return queryText(session, MARIADB_VARIABLES_SQL);
  const rows = await bestEffort(() => queryText(session, MYSQL_VARIABLES_SQL), []);
  return rows.length > 0 ? rows : queryText(session, 'SHOW GLOBAL VARIABLES');
}

export async function serverVariables(
  session: CatalogSession,
  kind: 'variables' | 'status',
): Promise<ServerVariable[]> {
  const rows =
    kind === 'status' ? await queryText(session, 'SHOW GLOBAL STATUS') : await readVariables(session);
  return rows.map(variable);
}

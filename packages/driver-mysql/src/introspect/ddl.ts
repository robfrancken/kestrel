import { suiteError, type ObjectRef } from '@suite/contracts';

import { ident, lit, queryText, type CatalogSession } from './catalog';

// `ddl()` (WP 1.2 item 9): the server's own SHOW CREATE output. Tables and views come back unqualified, so the
// script recreates them in whatever database it runs in.
//
// SHOW CREATE writes names in double quotes on a session with ANSI_QUOTES, which the SQL export's set-up turns off
// before its DDL runs (ROB-107). So the DDL is read with ANSI_QUOTES, and the combination modes that include it, taken
// out of the session's sql_mode, which is put back afterwards: names always come back in backticks.

const SHOW: Partial<Record<ObjectRef['kind'], { keyword: string; column: number }>> = {
  table: { keyword: 'TABLE', column: 1 },
  view: { keyword: 'VIEW', column: 1 },
  function: { keyword: 'FUNCTION', column: 2 },
  procedure: { keyword: 'PROCEDURE', column: 2 },
  trigger: { keyword: 'TRIGGER', column: 2 },
  sequence: { keyword: 'SEQUENCE', column: 1 },
};

/** The sql_mode values that make `"` quote names: ANSI_QUOTES and MySQL's and MariaDB's combinations holding it. */
const DOUBLE_QUOTE_MODES = new Set(['ANSI_QUOTES', 'ANSI', 'DB2', 'MAXDB', 'MSSQL', 'ORACLE', 'POSTGRESQL']);

/** Runs `read` on the session with no mode that makes `"` quote names, then puts its sql_mode back. */
async function withBacktickNames<T>(session: CatalogSession, read: () => Promise<T>): Promise<T> {
  const [[mode] = []] = await queryText(session, 'SELECT @@SESSION.sql_mode');
  const flags = (mode ?? '').split(',');
  if (!flags.some((flag) => DOUBLE_QUOTE_MODES.has(flag.toUpperCase()))) return read();
  const kept = flags.filter((flag) => !DOUBLE_QUOTE_MODES.has(flag.toUpperCase())).join(',');
  await queryText(session, `SET SESSION sql_mode = ${lit(kept)}`);
  try {
    return await read();
  } finally {
    await queryText(session, `SET SESSION sql_mode = ${lit(mode ?? '')}`);
  }
}

export async function readDdl(session: CatalogSession, database: string, ref: ObjectRef): Promise<string> {
  const show = SHOW[ref.kind];
  if (!show || (ref.kind === 'sequence' && session.server.flavor !== 'mariadb'))
    throw suiteError('UNSUPPORTED', `There is no DDL for a ${ref.kind} on this server.`);
  const [row] = await withBacktickNames(session, () =>
    queryText(session, `SHOW CREATE ${show.keyword} ${ident(database)}.${ident(ref.name)}`),
  );
  const ddl = row?.[show.column];
  // Routines come back with a NULL body when the user may run them but not read them.
  if (!ddl) throw suiteError('NOT_FOUND', `The definition of ${ref.name} isn't available to this user.`);
  return ddl;
}

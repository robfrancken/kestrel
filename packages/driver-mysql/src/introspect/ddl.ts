import { ftError, type ObjectRef } from '@suite/contracts';

import type { MysqlSession } from '../session';
import { ident, queryText } from './catalog';

// `ddl()` (WP 1.2 item 9): the server's own SHOW CREATE output. Tables and views come back unqualified, so the
// script recreates them in whatever database it runs in.

const SHOW: Partial<Record<ObjectRef['kind'], { keyword: string; column: number }>> = {
  table: { keyword: 'TABLE', column: 1 },
  view: { keyword: 'VIEW', column: 1 },
  function: { keyword: 'FUNCTION', column: 2 },
  procedure: { keyword: 'PROCEDURE', column: 2 },
  trigger: { keyword: 'TRIGGER', column: 2 },
  sequence: { keyword: 'SEQUENCE', column: 1 },
};

export async function readDdl(session: MysqlSession, database: string, ref: ObjectRef): Promise<string> {
  const show = SHOW[ref.kind];
  if (!show || (ref.kind === 'sequence' && session.server.flavor !== 'mariadb'))
    throw ftError('UNSUPPORTED', `There is no DDL for a ${ref.kind} on this server.`);
  const [row] = await queryText(session, `SHOW CREATE ${show.keyword} ${ident(database)}.${ident(ref.name)}`);
  const ddl = row?.[show.column];
  // Routines come back with a NULL body when the user may run them but not read them.
  if (!ddl) throw ftError('NOT_FOUND', `The definition of ${ref.name} isn't available to this user.`);
  return ddl;
}

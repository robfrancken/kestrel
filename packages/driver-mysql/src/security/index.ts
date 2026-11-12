import { suiteError } from '@suite/contracts';
import type { DriverDescriptor, DriverSession, IntrospectOptions } from '@suite/driver-api';

import { queryText, reporting } from '../introspect/catalog';
import { MysqlSession } from '../session';
import { currentAccount, listPrincipals, type Run } from './principals';
import { listPrivileges } from './privileges';

// The MySQL and MariaDB DriverDescriptor's accounts and privileges members (WP 5.11 plan §2.2): catalog statements on
// the session the core passes, each reported to `opts.onStatement` for the console log. The DDL is the dialect's
// (security/ddl.ts).

type Descriptor = Required<Pick<DriverDescriptor, 'principals' | 'currentAccount' | 'privileges'>>;

function mysqlSession(session: DriverSession): MysqlSession {
  if (!(session instanceof MysqlSession))
    throw suiteError('INTERNAL', 'The MySQL driver was handed a session it did not open');
  return session;
}

/** The session's catalog statements, every cell as text, each reported to `opts.onStatement`. */
const runOn =
  (session: MysqlSession, opts?: IntrospectOptions): Run =>
  (sql) =>
    queryText(reporting(session, opts), sql);

export const principalsMysql: Descriptor['principals'] = (session, opts) => {
  const own = mysqlSession(session);
  return listPrincipals(runOn(own, opts), own.server.flavor);
};

export const currentAccountMysql: Descriptor['currentAccount'] = (session, opts) => {
  const own = mysqlSession(session);
  return currentAccount(runOn(own, opts), own.server.flavor);
};

export const privilegesMysql: Descriptor['privileges'] = (session, scope, opts) => {
  const own = mysqlSession(session);
  return listPrivileges(runOn(own, opts), own.server.flavor, own.server.partialRevokes ?? null, scope);
};

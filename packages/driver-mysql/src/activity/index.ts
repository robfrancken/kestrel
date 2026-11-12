import { suiteError } from '@suite/contracts';
import type { DriverDescriptor, DriverSession, IntrospectOptions } from '@suite/driver-api';

import { reportingSession, type CatalogSession } from '../introspect/catalog';
import { MysqlSession } from '../session';
import { listLocks } from './locks';
import { listProcesses } from './processes';
import { serverStatus } from './status';
import { serverVariables } from './variables';

// The MySQL and MariaDB DriverDescriptor's server activity members (WP 4.1, WP 5.10 plan §2.2): catalog statements on
// the session the core passes, each reported to `opts.onStatement` for the console log. A kill is the dialect's
// (dialect/kill.ts), never one of these.

type Descriptor = Required<
  Pick<DriverDescriptor, 'processList' | 'locks' | 'serverStatus' | 'serverVariables'>
>;

/** The session's catalog queries, reporting each one. */
function catalogOf(session: DriverSession, opts?: IntrospectOptions): CatalogSession {
  if (!(session instanceof MysqlSession))
    throw suiteError('INTERNAL', 'The MySQL driver was handed a session it did not open');
  return reportingSession(session, opts);
}

export const processListMysql: Descriptor['processList'] = (session, opts) =>
  listProcesses(catalogOf(session, opts));

export const locksMysql: Descriptor['locks'] = (session, opts) => listLocks(catalogOf(session, opts));

export const serverStatusMysql: Descriptor['serverStatus'] = (session, opts) =>
  serverStatus(catalogOf(session, opts));

export const serverVariablesMysql: Descriptor['serverVariables'] = (session, kind, opts) =>
  serverVariables(catalogOf(session, opts), kind);

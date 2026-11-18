import { suiteError } from '@suite/contracts';
import type { DriverDescriptor, DriverSession, IntrospectOptions } from '@suite/driver-api';

import { reportingCatalog, type Catalog } from '../introspect/catalog';
import { PostgresSession } from '../session';
import { listLocks } from './locks';
import { listProcesses } from './processes';
import { serverStatus } from './status';
import { serverVariables } from './variables';

// The Postgres DriverDescriptor's server activity members (WP 4.1, WP 5.10 plan §2.2): catalog statements on the
// session the core passes, each reported to `opts.onStatement` for the console log. A kill is the dialect's
// (dialect/kill.ts), never one of these.

type Descriptor = Required<
  Pick<DriverDescriptor, 'processList' | 'locks' | 'serverStatus' | 'serverVariables'>
>;

/** The session's catalog queries, reporting each one (the security members use it too). */
export function catalogOf(session: DriverSession, opts?: IntrospectOptions): Catalog {
  if (!(session instanceof PostgresSession))
    throw suiteError('INTERNAL', 'The Postgres driver was handed a session it did not open');
  return reportingCatalog(session.catalog, opts);
}

export const processListPostgres: Descriptor['processList'] = (session, opts) =>
  listProcesses(catalogOf(session, opts));

export const locksPostgres: Descriptor['locks'] = (session, opts) => listLocks(catalogOf(session, opts));

export const serverStatusPostgres: Descriptor['serverStatus'] = (session, opts) =>
  serverStatus(catalogOf(session, opts));

export const serverVariablesPostgres: Descriptor['serverVariables'] = (session, kind, opts) =>
  serverVariables(catalogOf(session, opts), kind);

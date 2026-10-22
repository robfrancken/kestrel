import {
  GRANTS_MAX,
  type BoundedList,
  type ObjectRef,
  type PrincipalRef,
  type PrivilegeGrant,
} from '@suite/contracts';
import type { DriverSession, IntrospectOptions } from '@suite/driver-api';

import { onMeta } from '#core/activity/methods';
import type { ConnectionRuntime } from '#core/runtime/connection-runtime';
import { usersMethod, type UsersDeps } from './methods';

// users.privileges (WP 5.11 plan §2.3): the driver's grants for a principal, an object or a container. Where a session
// is bound to one database (Postgres), schema and object ACLs live in each database's own catalog, so another
// database's are read on `browse` in that database; the default one's on meta. Capped at GRANTS_MAX.

/** The database a scope's grants are read in: null for the default one, or where a session can switch. */
function readDatabase(runtime: ConnectionRuntime, object: ObjectRef | undefined): string | null {
  if (runtime.capabilities?.databaseSwitchInSession !== false || object === undefined) return null;
  const database = object.kind === 'database' ? object.name : object.database;
  return database === null || database === runtime.defaultDatabase() ? null : database;
}

/** The grant with the connection's id on the object it names. */
const withConnection = (grant: PrivilegeGrant, connectionId: string): PrivilegeGrant =>
  grant.object.kind === 'object'
    ? { ...grant, object: { ...grant.object, ref: { ...grant.object.ref, connectionId } } }
    : grant;

export async function listPrivileges(
  deps: UsersDeps,
  params: { connectionId: string; principal?: PrincipalRef; object?: ObjectRef },
  signal: AbortSignal,
): Promise<BoundedList<PrivilegeGrant>> {
  const { connectionId, principal, object } = params;
  const runtime = deps.connections.ready(connectionId);
  const privileges = usersMethod(runtime, 'privileges');
  const scope = { ...(principal ? { principal } : {}), ...(object ? { object } : {}) };
  const database = readDatabase(runtime, object);
  const read = (driver: DriverSession, opts: IntrospectOptions) => privileges(driver, scope, opts);
  const grants = await (database === null
    ? onMeta(deps, runtime, signal, read)
    : onMeta(deps, runtime, signal, read, { key: 'browse', database }));
  return {
    items: grants.slice(0, GRANTS_MAX).map((grant) => withConnection(grant, connectionId)),
    truncated: grants.length > GRANTS_MAX,
  };
}

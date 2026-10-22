import {
  LOCKS_MAX,
  SERVER_VARIABLES_MAX,
  type BoundedList,
  type ServerLock,
  type ServerStatus,
  type ServerVariable,
} from '@suite/contracts';

import { adminMethod, onMeta, type ActivityDeps } from './methods';

// activity.locks, .status and .variables (WP 5.10 plan §2.3): the driver's answer, read on the meta session, capped,
// each lock's relation given the connection's id.

type Connection = { connectionId: string };

export async function listLocks(
  deps: ActivityDeps,
  { connectionId }: Connection,
  signal: AbortSignal,
): Promise<BoundedList<ServerLock>> {
  const runtime = deps.connections.ready(connectionId);
  const locks = adminMethod(runtime, 'locks');
  const all = await onMeta(deps, runtime, signal, (driver, opts) => locks(driver, opts));
  return {
    items: all
      .slice(0, LOCKS_MAX)
      .map((lock) => (lock.relation ? { ...lock, relation: { ...lock.relation, connectionId } } : lock)),
    truncated: all.length > LOCKS_MAX,
  };
}

export function serverStatus(
  deps: ActivityDeps,
  { connectionId }: Connection,
  signal: AbortSignal,
): Promise<ServerStatus> {
  const runtime = deps.connections.ready(connectionId);
  const status = adminMethod(runtime, 'serverStatus');
  return onMeta(deps, runtime, signal, (driver, opts) => status(driver, opts));
}

export async function serverVariables(
  deps: ActivityDeps,
  { connectionId, kind }: Connection & { kind: 'variables' | 'status' },
  signal: AbortSignal,
): Promise<ServerVariable[]> {
  const runtime = deps.connections.ready(connectionId);
  const variables = adminMethod(runtime, 'serverVariables');
  const all = await onMeta(deps, runtime, signal, (driver, opts) => variables(driver, kind, opts));
  return all.slice(0, SERVER_VARIABLES_MAX);
}

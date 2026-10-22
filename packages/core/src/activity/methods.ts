import { suiteError, type DriverFeature } from '@suite/contracts';
import type { DriverDescriptor, DriverSession, IntrospectOptions } from '@suite/driver-api';

import { explainDeps, type ExplainDeps } from '#core/explain/plan';
import type { ConnectionRuntime } from '#core/runtime/connection-runtime';
import type { CoreServices } from '#core/services';

// What the server activity handlers share (WP 5.10 plan §2.3): their deps, the driver's optional reads (UNSUPPORTED
// without their feature), one queue slot of the meta session to run them in, and the errors kill and explain.running
// both give.

export type ActivityDeps = ExplainDeps & Pick<CoreServices, 'events' | 'jobs'>;

export function activityDeps(services: CoreServices): ActivityDeps {
  return { ...explainDeps(services), events: services.events, jobs: services.jobs };
}

type AdminRead = 'processList' | 'locks' | 'serverStatus' | 'serverVariables';

/** Whether the connection's driver declares `feature` (the UI hides what it doesn't). */
export const declares = (runtime: ConnectionRuntime, feature: DriverFeature): boolean =>
  runtime.capabilities?.features?.includes(feature) ?? false;

export const noActivity = (runtime: ConnectionRuntime) =>
  suiteError('UNSUPPORTED', `${runtime.descriptor.info.displayName} has no server activity to show.`);

/** The driver's optional read `name`, bound to its descriptor; UNSUPPORTED unless the driver has it and declares it. */
export function adminMethod<K extends AdminRead>(
  runtime: ConnectionRuntime,
  name: K,
): NonNullable<DriverDescriptor[K]> {
  const method = runtime.descriptor[name];
  if (!method || !declares(runtime, name)) throw noActivity(runtime);
  return method.bind(runtime.descriptor) as NonNullable<DriverDescriptor[K]>;
}

/**
 * Runs a driver read in one queue slot of the connection's `meta` session, on its default database, as the app's own
 * read: its statements reach the console log with origin `app` (SQL-12). `at` reads another database instead, on the
 * `browse` session as table browsing does (WP 5.11: a Postgres database's own grants).
 */
export async function onMeta<T>(
  deps: Pick<ActivityDeps, 'connections'>,
  runtime: ConnectionRuntime,
  signal: AbortSignal,
  read: (driver: DriverSession, opts: IntrospectOptions) => Promise<T>,
  at: { key: 'meta' | 'browse'; database: string | null } = {
    key: 'meta',
    database: runtime.defaultDatabase(),
  },
): Promise<T> {
  if (signal.aborted) throw suiteError('CANCELLED', 'Cancelled');
  const session = await deps.connections.session(runtime.connectionId, at.key, { database: at.database });
  return session.exclusive('app', (driver, tools) => read(driver, tools.opts));
}

/** The session ended, or its id now belongs to another one. */
export const processGone = () =>
  suiteError('NOT_FOUND', 'That session has already ended.', {
    hint: 'Refresh the list.',
    data: { reason: 'processGone' },
  });

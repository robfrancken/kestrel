import {
  suiteError,
  type ConnectionConfig,
  type JobInfo,
  type KillMode,
  type ServerProcess,
} from '@suite/contracts';
import {
  fakeSql,
  type DriverDescriptor,
  type DriverSession,
  type ExecuteOptions,
  type ExecuteResult,
  type FakeDriver,
} from '@suite/driver-api';

import { killProcess } from '#core/activity/kill';
import { listProcesses } from '#core/activity/list';
import type { ActivityDeps } from '#core/activity/methods';
import { silentLogger } from '#core/index';
import { runtimeInternals } from '#core/runtime/internals';
import { setupQuery } from '../query/setup';

// A FakeDriver connection for the server activity tests (WP 5.10 plan, PR 4): the fake server's own sessions, plus
// whatever a test adds to its process list, and other clients of the same server outside the runtime.

const signal = (): AbortSignal => new AbortController().signal;

/** One listed session, as a driver reports it. */
export const serverProcess = (id: string, overrides: Partial<ServerProcess> = {}): ServerProcess => ({
  id,
  user: 'bob',
  database: 'postgres',
  clientAddress: '10.0.0.2',
  applicationName: 'worker',
  state: 'active',
  query: 'SELECT 1',
  queryTruncated: false,
  backendStartedAt: '2026-10-22T10:00:00.000Z',
  queryStartedAt: '2026-10-22T10:01:00.000Z',
  durationMs: 1000,
  wait: null,
  blockedBy: [],
  background: false,
  own: false,
  ...overrides,
});

/** The fake driver with some members replaced. */
export const withMembers =
  (members: (fake: FakeDriver) => Partial<DriverDescriptor>) =>
  (fake: FakeDriver): DriverDescriptor => ({ ...fake.descriptor, ...members(fake) });

/**
 * Sessions of the fake driver that answer the statements `answer` takes (it returns a result) themselves, and pass the
 * rest to the fake: a driver's own replies the fake has no statement for.
 */
export const answering =
  (answer: (sql: string, opts: ExecuteOptions) => Promise<ExecuteResult> | null) =>
  (fake: FakeDriver): Partial<DriverDescriptor> => ({
    connect: async (params, signal) => {
      const session = await fake.descriptor.connect(params, signal);
      return {
        backendId: session.backendId,
        server: session.server,
        introspector: session.introspector,
        transactionState: () => session.transactionState(),
        currentDatabase: () => session.currentDatabase(),
        currentSchema: () => session.currentSchema(),
        isAlive: () => session.isAlive(),
        close: () => session.close(),
        execute: (sql, opts) => answer(sql, opts) ?? session.execute(sql, opts),
      } satisfies DriverSession;
    },
  });

/** The fake driver, listing `extra()` after the fake server's own sessions. */
export const withProcesses = (extra: () => ServerProcess[]) =>
  withMembers((fake) => ({
    processList: async (session, opts) => {
      const own = await fake.descriptor.processList?.(session, opts);
      if (!own) throw new Error('The fake driver lists processes');
      return [...own, ...extra()];
    },
  }));

export async function setupActivity(options: Parameters<typeof setupQuery>[0] = {}) {
  const t = await setupQuery(options);
  const internals = runtimeInternals(t.runtime);
  /** The jobs the stand-in job manager lists: a test pushes a running backup, say. */
  const jobs: JobInfo[] = [];
  // createRuntime returns only some of the services, so the deps are built here, as activityDeps builds them.
  const deps: ActivityDeps = {
    safety: t.runtime.safety,
    store: t.store,
    logger: silentLogger,
    events: t.events,
    connections: internals.connections,
    protection: internals.protection,
    jobs: {
      list: () => jobs,
      start: () => {
        throw new Error('The activity tests start no jobs');
      },
      cancel: () => undefined,
    },
  };

  /** Changes the connection's safe mode or environment. */
  const configure = (change: Partial<Pick<ConnectionConfig, 'safeMode' | 'environment'>>): void => {
    const config = t.store.connections.get('conn-1');
    if (!config) throw new Error('expected the connection');
    t.store.connections.save({ ...config, ...change });
  };

  /** A session of another client of the same fake server: listed, never one of the runtime's own. */
  const otherClient = async (): Promise<DriverSession> => {
    const connector = internals.connections.ready('conn-1').connector;
    if (!connector) throw new Error('expected an open connection');
    return t.fake.descriptor.connect(await connector.params(null), signal());
  };

  /** Another client running `sql` until `stop()` drops its session (closing it wouldn't end the statement). */
  const running = async (sql = fakeSql.sleep(30)) => {
    const other = await otherClient();
    const id = other.backendId ?? '';
    const outcome = other
      .execute(sql, {
        signal: signal(),
        batchSize: 1,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    for (let i = 0; i < 100 && t.fake.server.session(id)?.statement() === null; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    const stop = async (): Promise<void> => {
      t.fake.server.session(id)?.drop(suiteError('CONNECTION_LOST', 'The test is over'));
      await outcome;
    };
    return { other, id, outcome, stop };
  };

  const consoleEntries = (origin?: string) =>
    t.events
      .of('console.entry')
      .map(({ payload }) => payload as { sql: string; origin: string; sessionKey: string; status: string })
      .filter((entry) => origin === undefined || entry.origin === origin);

  const list = (includeIdle = true) => listProcesses(deps, { connectionId: 'conn-1', includeIdle }, signal());
  const kill = (processId: string, mode: KillMode, confirmationToken?: string) =>
    killProcess(
      deps,
      {
        connectionId: 'conn-1',
        processId,
        mode,
        ...(confirmationToken === undefined ? {} : { confirmationToken }),
      },
      signal(),
    );

  return { ...t, internals, deps, jobs, configure, otherClient, running, consoleEntries, list, kill };
}

export type ActivitySetup = Awaited<ReturnType<typeof setupActivity>>;

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionConfig, EventPayload, RoutedEvent } from '@suite/contracts';
import { createFakeDriver, type DriverDescriptor, type FakeDriver } from '@suite/driver-api';
import { afterEach, vi } from 'vitest';

import { createMemoryStore, silentLogger } from '#core/index';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import { createQueryRunner, type QueryRunner, type RunParams } from '#core/runtime/query/runner';
import { createDriverRegistry } from '#core/server/drivers';
import type { AppStore } from '#core/store/types';
import { connectionConfig, fakeMain, recordingEvents, windowA } from '../runtime/fakes';

// A connection runtime with one open FakeDriver connection, and a query runner on it.

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

export interface QuerySetup {
  runner: QueryRunner;
  fake: FakeDriver;
  store: AppStore;
  events: ReturnType<typeof recordingEvents>;
  runtime: ReturnType<typeof createRuntime>;
  /** Runs `sql` from window A and waits for query.runFinished. */
  runToEnd: (sql: string, params?: Partial<RunParams>) => Promise<RunOutcome>;
}

export interface RunOutcome {
  runId: string;
  /** This run's events, in order. */
  events: { event: string; payload: Record<string, unknown> }[];
  finished: EventPayload<'query.statementFinished'>[];
  runFinished: EventPayload<'query.runFinished'>;
}

export async function setupQuery(
  options: {
    config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
    descriptor?: (fake: FakeDriver) => DriverDescriptor;
    runner?: Partial<Parameters<typeof createQueryRunner>[0]>;
    fake?: Parameters<typeof createFakeDriver>[0];
    /** Runs before the connection opens: to grant a SQLite file, say. */
    beforeOpen?: (store: AppStore) => Promise<void>;
  } = {},
): Promise<QuerySetup> {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-query-'));
  const fake = createFakeDriver(options.fake);
  const store = createMemoryStore();
  store.connections.save(connectionConfig({ safeMode: 'off', ...options.config }));
  store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:pw', backend: 'keychain' });
  const events = recordingEvents();
  const runtime = createRuntime({
    store,
    main: fakeMain().main,
    drivers: createDriverRegistry([options.descriptor ? options.descriptor(fake) : fake.descriptor]),
    events,
    logger: silentLogger,
    paths: { dataDir: root, tempDir: path.join(root, 'tmp'), logsDir: path.join(root, 'logs') },
  });
  const internals = runtimeInternals(runtime);
  // The runner createRuntime registers, unless a test needs other settings (a second runner then runs beside it).
  const runner = options.runner
    ? createQueryRunner({
        connections: internals.connections,
        results: runtime.results,
        safety: runtime.safety,
        store,
        events,
        logger: silentLogger,
        schema: internals.schema,
        ...options.runner,
      })
    : internals.queries;
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  await options.beforeOpen?.(store);
  await runtime.connections.open('conn-1', windowA);

  async function runToEnd(sql: string, params: Partial<RunParams> = {}): Promise<RunOutcome> {
    const started = await runner.run(
      { connectionId: 'conn-1', sessionKey: 'tab:t1', sql, sqlOffset: 0, ...params },
      windowA,
    );
    if (started.status !== 'started') throw new Error('expected the run to start');
    return waitForRun(events, started.runId);
  }

  return { runner, fake, store, events, runtime, runToEnd };
}

const RUN_EVENTS = new Set<string>([
  'query.statementStarted',
  'query.statementProgress',
  'query.resultOpened',
  'query.resultProgress',
  'query.statementFinished',
  'query.runFinished',
]);

/** Waits for a run's query.runFinished and collects its events (progress events by their result ids). */
export async function waitForRun(
  events: ReturnType<typeof recordingEvents>,
  runId: string,
  timeout = 5000,
): Promise<RunOutcome> {
  const runFinished = await vi.waitFor(
    () => {
      const found = events
        .of('query.runFinished')
        .find((e) => (e.payload as EventPayload<'query.runFinished'>).runId === runId);
      if (!found) throw new Error('still running');
      return found.payload as EventPayload<'query.runFinished'>;
    },
    { timeout, interval: 5 },
  );
  const resultIds = new Set(
    events
      .of('query.resultOpened')
      .map((e) => e.payload as EventPayload<'query.resultOpened'>)
      .filter((p) => p.runId === runId)
      .map((p) => p.result.resultId),
  );
  const mine = events.sent
    .filter((e) => RUN_EVENTS.has(e.event))
    .map((e) => ({ event: e.event, payload: e.payload as Record<string, unknown>, to: e.to }))
    .filter((e) => e.payload['runId'] === runId || resultIds.has(e.payload['resultId'] as string));
  return {
    runId,
    events: mine,
    finished: mine
      .filter((e) => e.event === 'query.statementFinished')
      .map((e) => e.payload as EventPayload<'query.statementFinished'>),
    runFinished,
  };
}

export type { RoutedEvent };

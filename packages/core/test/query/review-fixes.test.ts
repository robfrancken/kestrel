import type { EventPayload } from '@suite/contracts';
import {
  fakeSql,
  type DriverDescriptor,
  type DriverSession,
  type ExecuteOptions,
  type FakeDriver,
} from '@suite/driver-api';
import { describe, expect, it, vi } from 'vitest';

import { windowA } from '../runtime/fakes';
import { setupQuery, waitForRun, type QuerySetup } from './setup';

// Findings from the final review of WP 1.6c.

/** Sessions whose `INSERT … RETURNING` returns 30 rows one by one, noting whether it was aborted. */
function returningWrites(log: { aborted: boolean }) {
  return (fake: FakeDriver): DriverDescriptor => ({
    ...fake.descriptor,
    async connect(params, signal) {
      const inner = await fake.descriptor.connect(params, signal);
      return new Proxy(inner, {
        get(target, prop, receiver) {
          if (prop !== 'execute') return Reflect.get(target, prop, receiver) as unknown;
          return async (sql: string, opts: ExecuteOptions) => {
            if (!sql.startsWith('INSERT')) return target.execute(sql, opts);
            opts.onColumns([{ name: 'id', typeName: 'int4', kind: 'number', nullable: false, source: null }]);
            for (let i = 0; i < 30; i++) {
              if (opts.signal.aborted) {
                log.aborted = true;
                throw Object.assign(new Error('cancelled'), { code: 'CANCELLED', retryable: false });
              }
              await opts.onRows([[i]]);
            }
            return { returnedRows: true, rowsAffected: 30, command: 'INSERT', lastInsertId: null };
          };
        },
      });
    },
  });
}

async function start(setup: QuerySetup, sql: string, extra: Record<string, unknown> = {}) {
  const started = await setup.runner.run(
    { connectionId: 'conn-1', sessionKey: 'tab:t1', sql, sqlOffset: 0, ...extra },
    windowA,
  );
  if (started.status !== 'started') throw new Error('expected the run to start');
  return started.runId;
}

const historyDatabases = (setup: QuerySetup, sql: string) =>
  setup.store.history
    .search({ limit: 100 })
    .filter((e) => e.sql === sql)
    .map((e) => e.database);

describe('maxRows and statements that change data', () => {
  it('keeps a write running past maxRows, storing only maxRows rows', async () => {
    const log = { aborted: false };
    const setup = await setupQuery({ descriptor: returningWrites(log) });
    const run = await setup.runToEnd('INSERT INTO t VALUES (1) RETURNING *', { options: { maxRows: 10 } });
    expect(log.aborted).toBe(false);
    expect(run.finished[0]).toMatchObject({ status: 'ok', rowsAffected: 30, command: 'INSERT' });
    expect(setup.runtime.results.info(run.finished[0]!.resultId!)).toMatchObject({
      rowCount: 10,
      truncated: true,
    });
  });
});

describe('the database a run uses', () => {
  it('does not switch the tab’s database for a run the gate stops', async () => {
    const setup = await setupQuery({
      config: { safeMode: 'confirmAll' },
      fake: { databases: ['postgres', 'other'] },
    });
    const params = { connectionId: 'conn-1', sessionKey: 'tab:t1' as const, sqlOffset: 0 };
    const asked = await setup.runner.run({ ...params, sql: 'SELECT 9 AS z', database: 'other' }, windowA);
    expect(asked.status).toBe('needsConfirmation');
    const confirm = await setup.runner.run({ ...params, sql: 'SELECT 1 AS a' }, windowA);
    if (confirm.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    const started = await setup.runner.run(
      { ...params, sql: 'SELECT 1 AS a', confirmationToken: confirm.token },
      windowA,
    );
    if (started.status !== 'started') throw new Error('expected the run to start');
    await waitForRun(setup.events, started.runId);
    expect(historyDatabases(setup, 'SELECT 1 AS a')).toEqual(['postgres']);
  });

  it('runs every statement of a run in the database it started with', async () => {
    const setup = await setupQuery({ fake: { databases: ['postgres', 'other'] } });
    const first = await start(setup, `${fakeSql.sleep(0.3)}; SELECT 1 AS a`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = await start(setup, 'SELECT 2 AS b', { database: 'other' });
    await waitForRun(setup.events, first);
    await waitForRun(setup.events, second);
    expect(historyDatabases(setup, 'SELECT 1 AS a')).toEqual(['postgres']);
    expect(historyDatabases(setup, 'SELECT 2 AS b')).toEqual(['other']);
  });
});

/** A descriptor whose cancel is recorded and behaves as `mode` says. */
function cancelling(cancels: DriverSession[], mode: 'works' | 'fails' | 'hangs') {
  return (fake: FakeDriver): DriverDescriptor => ({
    ...fake.descriptor,
    async cancel(target, connectAux) {
      cancels.push(target);
      if (mode === 'fails') throw new Error('cancel failed');
      if (mode === 'hangs') return new Promise<void>(() => undefined);
      await fake.descriptor.cancel(target, connectAux);
    },
  });
}

const statementStarted = (setup: QuerySetup, runId: string) =>
  vi.waitFor(() => {
    const seen = setup.events
      .of('query.statementStarted')
      .some((e) => (e.payload as EventPayload<'query.statementStarted'>).runId === runId);
    if (!seen) throw new Error('not started');
  });

describe('cancel reaches only its own statement', () => {
  it('does not cancel on the server a statement still queued behind another run', async () => {
    const cancels: DriverSession[] = [];
    const setup = await setupQuery({ descriptor: cancelling(cancels, 'works') });
    const ahead = await start(setup, fakeSql.sleep(0.4));
    const queued = await start(setup, fakeSql.sleep(5));
    await statementStarted(setup, queued);
    await setup.runner.cancel(queued, windowA);
    expect(cancels).toEqual([]);
    expect((await waitForRun(setup.events, ahead)).runFinished.status).toBe('ok');
    expect((await waitForRun(setup.events, queued)).runFinished.status).toBe('cancelled');
  });

  it('gives up on a server cancel that never answers', async () => {
    const setup = await setupQuery({ descriptor: cancelling([], 'hangs') });
    const runId = await start(setup, fakeSql.sleep(10));
    await statementStarted(setup, runId);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const at = Date.now();
    await setup.runner.cancel(runId, windowA);
    expect(Date.now() - at).toBeLessThan(3000);
    expect((await waitForRun(setup.events, runId)).runFinished.status).toBe('cancelled');
  });

  it('closes the session when the server cancel failed, so the next run gets a fresh one', async () => {
    const setup = await setupQuery({ descriptor: cancelling([], 'fails') });
    const runId = await start(setup, fakeSql.sleep(10));
    await statementStarted(setup, runId);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await setup.runner.cancel(runId, windowA);
    await waitForRun(setup.events, runId);
    const closed = setup.events
      .of('session.state')
      .map((e) => e.payload as EventPayload<'session.state'>)
      .some((s) => s.sessionKey === 'tab:t1' && !s.open);
    expect(closed).toBe(true);
    expect((await setup.runToEnd('SELECT 1 AS a')).finished[0]?.status).toBe('ok');
  });
});

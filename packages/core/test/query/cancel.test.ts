import type { EventPayload } from '@suite/contracts';
import { fakeSql, type DriverDescriptor, type DriverSession, type FakeDriver } from '@suite/driver-api';
import { vi, describe, expect, it } from 'vitest';

import { runtimeInternals } from '#core/runtime/internals';
import { CANCEL_GIVE_UP_MS, cancelOnServer } from '#core/runtime/query/cancel';
import { windowA, windowB } from '../runtime/fakes';
import { setupQuery, waitForRun, type QuerySetup } from './setup';

// query.cancel (spec 01 §4.2, acceptance criterion 5): the running statement ends `cancelled` within 1 s through the
// driver's cancel, the rest are `skipped`, and the session stays usable.

/** A descriptor that records cancel calls, optionally failing them or never answering. */
function recordingCancel(cancels: DriverSession[], mode: 'works' | 'fails' | 'hangs' = 'works') {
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

/** A descriptor that records the statements each driver session it opens is sent (the cancel connection's too). */
function recordingSessions(sessions: string[][]) {
  return (fake: FakeDriver): DriverDescriptor => ({
    ...fake.descriptor,
    async connect(params, signal) {
      const driver = await fake.descriptor.connect(params, signal);
      const sent: string[] = [];
      sessions.push(sent);
      const execute = driver.execute.bind(driver);
      driver.execute = (sql, opts) => {
        sent.push(sql);
        return execute(sql, opts);
      };
      return driver;
    },
  });
}

async function startSleeping(setup: QuerySetup, sql = `${fakeSql.sleep(10)}; SELECT 1 AS a`) {
  const started = await setup.runner.run(
    { connectionId: 'conn-1', sessionKey: 'tab:t1', sql, sqlOffset: 0 },
    windowA,
  );
  if (started.status !== 'started') throw new Error('expected the run to start');
  await vi.waitFor(() => {
    const running = setup.events
      .of('query.statementStarted')
      .some((e) => (e.payload as EventPayload<'query.statementStarted'>).runId === started.runId);
    if (!running) throw new Error('not started yet');
  });
  // Let the statement reach the driver.
  await new Promise((resolve) => setTimeout(resolve, 20));
  return started.runId;
}

describe('query.cancel', () => {
  it('cancels through the driver within 1 s, skips the rest, and leaves the session usable', async () => {
    const cancels: DriverSession[] = [];
    const setup = await setupQuery({ descriptor: recordingCancel(cancels) });
    const runId = await startSleeping(setup);
    const at = Date.now();
    await setup.runner.cancel(runId, windowA);
    const run = await waitForRun(setup.events, runId);
    expect(Date.now() - at).toBeLessThan(1000);
    expect(cancels).toHaveLength(1);
    expect(run.finished.map((f) => f.status)).toEqual(['cancelled', 'skipped']);
    expect(run.runFinished.status).toBe('cancelled');
    const again = await setup.runToEnd('SELECT 2 AS b');
    expect(again.finished[0]?.status).toBe('ok');
  });

  it('still ends the statement within 1 s when the driver cancel fails', async () => {
    const setup = await setupQuery({ descriptor: recordingCancel([], 'fails') });
    const runId = await startSleeping(setup);
    const at = Date.now();
    await setup.runner.cancel(runId, windowA);
    const run = await waitForRun(setup.events, runId);
    expect(Date.now() - at).toBeLessThan(1000);
    expect(run.runFinished.status).toBe('cancelled');
  });

  it('records the cancelled statement in history', async () => {
    const setup = await setupQuery();
    const runId = await startSleeping(setup, fakeSql.sleep(10));
    await setup.runner.cancel(runId, windowA);
    await waitForRun(setup.events, runId);
    expect(setup.store.history.search({ limit: 10 })).toMatchObject([{ status: 'cancelled' }]);
  });

  it('does nothing for an unknown or finished run', async () => {
    const setup = await setupQuery();
    await expect(setup.runner.cancel('run_unknown', windowA)).resolves.toBeUndefined();
    const run = await setup.runToEnd('SELECT 1 AS a');
    await expect(setup.runner.cancel(run.runId, windowA)).resolves.toBeUndefined();
  });

  it("answers NOT_FOUND to a window cancelling another window's run", async () => {
    const setup = await setupQuery();
    const runId = await startSleeping(setup);
    await expect(setup.runner.cancel(runId, windowB)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await setup.runner.cancel(runId, windowA);
    await waitForRun(setup.events, runId);
  });

  it('runs no startup SQL on the short-lived cancel connection (database 1.x §7.1, CONN-11)', async () => {
    const sessions: string[][] = [];
    const setup = await setupQuery({
      config: { startupSql: "SET TIME ZONE 'UTC'" },
      descriptor: recordingSessions(sessions),
    });
    const runId = await startSleeping(setup);
    await setup.runner.cancel(runId, windowA);
    await waitForRun(setup.events, runId);
    const aux = sessions.filter((sent) => sent.some((sql) => sql.includes('fake_cancel')));
    expect(aux).toEqual([[expect.stringContaining('fake_cancel') as string]]);
    // The meta and tab: sessions ran it first.
    expect(sessions.filter((sent) => sent[0] === "SET TIME ZONE 'UTC'")).toHaveLength(2);
  });

  it('cancelling a query queued behind an exclusive slot leaves the slot alone (review of #139)', async () => {
    const cancels: DriverSession[] = [];
    const setup = await setupQuery({ descriptor: recordingCancel(cancels) });
    const session = await runtimeInternals(setup.runtime).connections.session('conn-1', 'tab:t1');
    const slot = session.exclusive('editor', (driver) =>
      driver.execute(fakeSql.sleep(0.3), {
        signal: new AbortController().signal,
        batchSize: 1,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      }),
    );
    const runId = await startSleeping(setup, 'SELECT 1 AS a');
    await setup.runner.cancel(runId, windowA);
    expect(cancels).toEqual([]);
    // The slot's statement ran to its end: no server cancel reached it.
    await expect(slot).resolves.toMatchObject({ returnedRows: false });
    expect((await waitForRun(setup.events, runId)).runFinished.status).toBe('cancelled');
    expect(session.isClosed()).toBe(false);
  });

  it('cancels the runs of a window that disconnects', async () => {
    const setup = await setupQuery();
    const runId = await startSleeping(setup);
    const at = Date.now();
    await runtimeInternals(setup.runtime).releaseOrigin(windowA);
    const run = await waitForRun(setup.events, runId);
    expect(Date.now() - at).toBeLessThan(1000);
    expect(run.runFinished.status).toBe('cancelled');
  });
});

// cancelOnServer (WP 5.9 PR C): the runner's server cancel, shared with explain.plan.
describe('cancelOnServer', () => {
  /** The tab session of an open connection, running a statement of `seconds`. */
  async function sleeping(setup: QuerySetup, seconds = 10) {
    const internals = runtimeInternals(setup.runtime);
    const runtime = internals.connections.ready('conn-1');
    const session = await internals.connections.session('conn-1', 'tab:t1');
    const running = session.execute(fakeSql.sleep(seconds), {
      origin: 'editor',
      signal: new AbortController().signal,
      batchSize: 100,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { runtime, session, running };
  }

  it('cancels through the driver with an aux connection', async () => {
    const sessions: string[][] = [];
    const setup = await setupQuery({ descriptor: recordingSessions(sessions) });
    const { runtime, session, running } = await sleeping(setup);
    await expect(cancelOnServer(runtime, session, () => true)).resolves.toBe(true);
    // The fake cancels from a session of its own, opened for the cancel.
    const aux = sessions.filter((sent) => sent.some((sql) => sql.includes('fake_cancel')));
    expect(aux).toEqual([[expect.stringContaining('fake_cancel') as string]]);
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('gives up after CANCEL_GIVE_UP_MS when the server never answers, so the caller closes the session', async () => {
    const cancels: DriverSession[] = [];
    const setup = await setupQuery({ descriptor: recordingCancel(cancels, 'hangs') });
    const { runtime, session, running } = await sleeping(setup, 3);
    void running.catch(() => undefined);
    const at = Date.now();
    await expect(cancelOnServer(runtime, session, () => true)).resolves.toBe(false);
    expect(Date.now() - at).toBeGreaterThanOrEqual(CANCEL_GIVE_UP_MS - 50);
    expect(Date.now() - at).toBeLessThan(CANCEL_GIVE_UP_MS + 1000);
    expect(cancels).toEqual([session.driver]);
    await session.close();
  });

  it('never cancels through the aux connection once the statement has ended', async () => {
    const sessions: string[][] = [];
    const setup = await setupQuery({ descriptor: recordingSessions(sessions) });
    const { runtime, session, running } = await sleeping(setup, 1);
    void running.catch(() => undefined);
    await expect(cancelOnServer(runtime, session, () => false)).rejects.toMatchObject({ code: 'CANCELLED' });
    // The auxiliary connection was opened, then closed unused.
    expect(sessions).toHaveLength(3);
    expect(sessions.some((sent) => sent.some((sql) => sql.includes('fake_cancel')))).toBe(false);
    await session.close();
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { EventPayload, ResultInfo } from '@suite/contracts';
import { mariadbDescriptor, mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';

import { silentLogger } from '#core/index';
import { createJobManager } from '#core/jobs';
import { createDriverRegistry } from '#core/server/drivers';
import type { CoreServices } from '#core/services';
import { waitForRun } from '../query/setup';
import { fakeMain, windowA } from '../runtime/fakes';
import { liveDatabase, type Server } from './live';

// The transfer jobs against the shared Docker servers: liveDatabase's runtime plus a job manager, as CoreServices,
// with a scratch folder for files.

export async function liveTransfer(target: Server) {
  const live = await liveDatabase(target);
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-transfer-integration-'));
  const base = {
    store: live.store,
    main: fakeMain().main,
    drivers: createDriverRegistry([postgresDescriptor, mysqlDescriptor, mariadbDescriptor]),
    events: live.events,
    logger: silentLogger,
    paths: { dataDir: dir, tempDir: path.join(dir, 'tmp'), logsDir: path.join(dir, 'logs') },
    ...live.runtime,
  };
  const services: CoreServices = { ...base, jobs: createJobManager(base) };

  /** Runs statements on the test database, outside any job. */
  async function sql(...statements: string[]): Promise<void> {
    const session = await live.internals.connections.session('db', 'tab:setup');
    for (const statement of statements)
      await session.execute(statement, {
        origin: 'editor',
        signal: new AbortController().signal,
        batchSize: 1000,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      });
  }

  /** Rows of a query on the test database. */
  async function rows(query: string): Promise<unknown[][]> {
    const session = await live.internals.connections.session('db', 'tab:setup');
    const out: unknown[][] = [];
    await session.execute(query, {
      origin: 'editor',
      signal: new AbortController().signal,
      batchSize: 1000,
      onColumns: () => undefined,
      onRows: (batch) => {
        out.push(...batch);
        return Promise.resolve();
      },
    });
    return out;
  }

  async function finished(jobId: string, timeoutMs = 120_000): Promise<EventPayload<'job.finished'>> {
    const start = Date.now();
    for (;;) {
      const found = live.events
        .of('job.finished')
        .map((e) => e.payload as EventPayload<'job.finished'>)
        .find((p) => p.jobId === jobId);
      if (found) return found;
      if (Date.now() - start > timeoutMs) throw new Error(`Job ${jobId} did not finish`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** Runs `sql` on a query tab and returns the result query.resultOpened reported. */
  async function queryResult(sql: string): Promise<ResultInfo> {
    const started = await live.internals.queries.run(
      { connectionId: 'db', sessionKey: 'tab:q', sql, sqlOffset: 0 },
      windowA,
    );
    if (started.status !== 'started') throw new Error('expected the run to start');
    const run = await waitForRun(live.events, started.runId, 15_000);
    const opened = run.events.find((e) => e.event === 'query.resultOpened');
    if (!opened) throw new Error(`${sql} opened no result`);
    return (opened.payload as EventPayload<'query.resultOpened'>).result;
  }

  async function cleanup(): Promise<void> {
    await live.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }

  return { ...live, services, dir, sql, rows, finished, queryResult, cleanup };
}

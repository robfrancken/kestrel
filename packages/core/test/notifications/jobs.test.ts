import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { suiteError, type JobKind } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { createJobManager } from '#core/jobs';
import { createNotificationsService } from '#core/notifications/service';
import type { ConnectionManager } from '#core/services';
import { createMemoryStore } from '#core/store/memory';
import { runTool } from '#core/transfer/tools/run';
import { connectionConfig, recordingEvents, recordingLogger, windowA } from '../runtime/fakes';

// Long jobs post a notification when they finish or fail (suite principles §7): backup and restore always, other kinds
// after 10 s or more, cancelled jobs never. The text is the job's title, the connection's name and database, and its
// summary or error message, which hold no secrets.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const events = recordingEvents();
  const logger = recordingLogger();
  const clock = { ms: 0 };
  const connections = { closeSession: () => Promise.resolve() } as unknown as ConnectionManager;
  const store = createMemoryStore();
  store.connections.save(connectionConfig({ name: 'prod-eu', database: 'shop' }));
  const notifications = createNotificationsService({ store, events });
  const jobs = createJobManager(
    { connections, events, logger, notifications, store },
    { now: () => clock.ms, cancelGraceMs: 10 },
  );
  const finished = (): Promise<void> =>
    expect.poll(() => events.of('job.finished').length, { timeout: 5000 }).toBeGreaterThan(0);
  return { jobs, events, logger, clock, notifications, finished, store };
}

const meta = (title = 'Back up shop to shop.sql') => ({ connectionId: 'conn-1', title, origin: windowA });

describe('job notifications', () => {
  it('a finished backup posts its title and summary', async () => {
    const t = setup();
    t.jobs.start('backup', meta(), () => Promise.resolve({ summary: 'shop backed up with pg_dump' }));
    await t.finished();
    expect(t.notifications.list()).toMatchObject([
      {
        applet: 'database',
        level: 'success',
        title: 'Back up shop to shop.sql finished',
        body: 'prod-eu · shop · shop backed up with pg_dump',
        link: null,
        read: false,
      },
    ]);
  });

  it('a failing restore posts the error message', async () => {
    const t = setup();
    t.jobs.start('restore', meta('Restore shop from shop.sql'), () =>
      Promise.reject(suiteError('TOOL_FAILED', 'psql failed (exit code 3)')),
    );
    await t.finished();
    expect(t.notifications.list()).toMatchObject([
      {
        level: 'error',
        title: 'Restore shop from shop.sql failed',
        body: 'prod-eu · shop · psql failed (exit code 3)',
      },
    ]);
  });

  it('names the connection alone when it has no database, and nothing when it is gone', async () => {
    const t = setup();
    t.store.connections.save(connectionConfig({ id: 'conn-2', name: 'local', database: null }));
    t.jobs.start('backup', { ...meta(), connectionId: 'conn-2' }, () => Promise.resolve({}));
    t.jobs.start('backup', { ...meta(), connectionId: 'gone' }, () => Promise.resolve({ summary: 'done' }));
    await expect.poll(() => t.events.of('job.finished').length, { timeout: 5000 }).toBe(2);
    expect(
      t.notifications
        .list()
        .map((n) => n.body)
        .sort(),
    ).toEqual(['done', 'local']);
  });

  it('never names the host, user or file of the connection', async () => {
    const t = setup();
    t.jobs.start('backup', meta(), () => Promise.resolve({}));
    await t.finished();
    const [posted] = t.notifications.list();
    expect(posted?.body).toBe('prod-eu · shop');
    expect(JSON.stringify(posted)).not.toMatch(/db\.internal|alice/);
  });

  it.each<[JobKind, number, number]>([
    ['export', 9_999, 0],
    ['export', 10_000, 1],
    ['runSqlFile', 12_000, 1],
    ['importCsv', 500, 0],
  ])('a %s job that ran %i ms posts %i notification(s)', async (kind, ms, count) => {
    const t = setup();
    t.jobs.start(kind, meta('Export users'), () => {
      t.clock.ms += ms;
      return Promise.resolve({});
    });
    await t.finished();
    expect(t.notifications.list()).toHaveLength(count);
  });

  it('a cancelled job never posts', async () => {
    const t = setup();
    const info = t.jobs.start(
      'backup',
      meta(),
      (job) =>
        new Promise((_resolve, reject) =>
          job.signal.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );
    await Promise.resolve();
    t.jobs.cancel(info.jobId);
    await t.finished();
    expect(t.notifications.list()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')(
    "a failing backup's notification and log never carry the connection's password",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'suite-notify-'));
      dirs.push(dir);
      const password = 'hunter2';
      // A stand-in pg_dump that complains with the password it was given, as a misbehaving tool might.
      const tool = path.join(dir, 'pg_dump.cjs');
      writeFileSync(
        tool,
        'console.error(`FATAL: password "${process.env.PGPASSWORD}" rejected`); process.exit(1);',
      );
      const t = setup();
      t.jobs.start('backup', meta(), (job) =>
        runTool({
          command: process.execPath,
          args: [tool],
          env: { PGPASSWORD: password },
          signal: job.signal,
          secrets: [password],
          onOutput: () => undefined,
        }).then(() => ({})),
      );
      await t.finished();
      const [posted] = t.notifications.list();
      expect(posted).toMatchObject({ level: 'error', title: 'Back up shop to shop.sql failed' });
      const said = JSON.stringify([t.notifications.list(), t.events.sent, t.logger.lines]);
      expect(said).not.toContain(password);
    },
  );
});

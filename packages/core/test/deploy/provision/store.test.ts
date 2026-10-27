import { SECRET_NAME_PATTERN, type ProvisionRunState, type ServerDraft } from '@suite/contracts';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { MIGRATIONS, migrate } from '#core/store/sqlite/migrate';

import type { StoredProvisionRun, StoredServerJob } from '#core/store/types';
import { STORES, useStore, type StoreFixture } from '../../store/fixtures';
import { changeSet } from '../jobs/fixtures';
import { profile } from './fixtures';

// Deploy Phase 3 plan §3.3: this machine's provisioning runs, in both stores. Runs go with their Server, page newest
// first as summaries, and prune to a limit per Server that spares unfinished runs. A run keeps its plan's requests and
// operations hashes, never a file's text, and nothing secret-named. A provisioning step's job is a server job too.

const draft: ServerDraft = {
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'root',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'staging',
  color: null,
  secretPolicy: 'store',
};

function setup(f: StoreFixture) {
  const server = f.store.servers.insert(draft);
  const other = f.store.servers.insert({ ...draft, name: 'web-2', host: 'web-2.example.com' });
  let minute = 0;
  const row = (
    provisionId: string,
    state: ProvisionRunState = 'succeeded',
    serverId = server.id,
  ): StoredProvisionRun => {
    minute++;
    return {
      run: {
        provisionId,
        serverId,
        serverName: 'web-1',
        projectId: 'p1',
        environmentKey: 'staging',
        state,
        currentModule: state === 'running' ? 'nginx' : null,
        startedAt: `2026-10-27T09:${String(minute).padStart(2, '0')}:00.000Z`,
        finishedAt: state === 'running' ? null : '2026-10-27T10:00:00.000Z',
        failedModule: state === 'failed' ? 'nginx' : null,
        profile,
        modules: [
          { id: 'base', state: 'succeeded', jobIds: ['job_1'] },
          { id: 'nginx', state: state === 'failed' ? 'failed' : 'pending', jobIds: [] },
        ],
        error:
          state === 'failed'
            ? { code: 'TOOL_FAILED', message: 'nginx failed', retryable: false, data: { reason: 'x' } }
            : null,
      },
      plan: {
        hash: 'a'.repeat(64),
        approvalId: 'ap1',
        context: { projectId: 'p1', environmentKey: 'staging' },
        rung: { rung: 'confirm', source: 'personal', team: null },
        binding: { host: draft.host, port: 22, user: 'root', environment: 'staging' },
        items: [
          {
            module: 'base',
            request: { area: 'provision', step: 'base' },
            operationsHash: 'b'.repeat(64),
            jobId: 'job_1',
            state: 'succeeded',
          },
          {
            module: 'nginx',
            request: { area: 'provision', step: 'nginx' },
            operationsHash: 'c'.repeat(64),
            jobId: null,
            state: 'pending',
          },
        ],
      },
    };
  };
  return { server, other, row };
}

const ids = (page: { runs: { provisionId: string }[] } | null): string[] =>
  page?.runs.map((r) => r.provisionId) ?? [];

/** Every key at every depth. */
const keysOf = (value: unknown): string[] =>
  value !== null && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, inner]) => [
        ...(Array.isArray(value) ? [] : [key]),
        ...keysOf(inner),
      ])
    : [];

describe.each(STORES)('%s store: provisioning runs', (_name, make) => {
  const f = useStore(make);

  it('puts, replaces and reads a run whole, with its plan', () => {
    const { row } = setup(f);
    const first = row('prov_1', 'running');
    f.store.provisionRuns.put(first);
    expect(f.store.provisionRuns.get('prov_1')).toEqual(first);
    const failed = row('prov_1', 'failed');
    f.store.provisionRuns.put(failed);
    expect(f.store.provisionRuns.get('prov_1')).toEqual(failed);
    expect(f.store.provisionRuns.get('prov_missing')).toBeNull();
    // Names, hashes and public keys only.
    expect(keysOf(failed).filter((key) => SECRET_NAME_PATTERN.test(key))).toEqual([]);
  });

  it('lists a Server’s runs newest first as summaries, a page at a time', () => {
    const { row, other } = setup(f);
    for (const id of ['prov_1', 'prov_2', 'prov_3']) f.store.provisionRuns.put(row(id));
    f.store.provisionRuns.put(row('prov_x', 'succeeded', other.id));
    const server = f.store.servers.list().find((s) => s.name === 'web-1')!;
    const first = f.store.provisionRuns.list(server.id, { limit: 2 });
    expect(ids(first)).toEqual(['prov_3', 'prov_2']);
    expect(first?.more).toBe(true);
    expect(first?.runs[0]).toEqual({
      provisionId: 'prov_3',
      serverId: server.id,
      serverName: 'web-1',
      projectId: 'p1',
      environmentKey: 'staging',
      state: 'succeeded',
      currentModule: null,
      startedAt: '2026-10-27T09:03:00.000Z',
      finishedAt: '2026-10-27T10:00:00.000Z',
      failedModule: null,
    });
    const next = f.store.provisionRuns.list(server.id, { after: 'prov_2', limit: 2 });
    expect([ids(next), next?.more]).toEqual([['prov_1'], false]);
    expect(f.store.provisionRuns.list(server.id, { after: 'prov_x', limit: 2 })).toBeNull();
  });

  it('lists the unfinished runs oldest first, and prunes finished ones past the limit', () => {
    const { row, server } = setup(f);
    f.store.provisionRuns.put(row('prov_1', 'detached'));
    for (const id of ['prov_2', 'prov_3', 'prov_4']) f.store.provisionRuns.put(row(id));
    f.store.provisionRuns.put(row('prov_5', 'waitingGuard'));
    expect(f.store.provisionRuns.unfinished().map((r) => r.run.provisionId)).toEqual(['prov_1', 'prov_5']);
    expect(f.store.provisionRuns.prune(server.id, 2)).toBe(2);
    expect(ids(f.store.provisionRuns.list(server.id, { limit: 10 }))).toEqual(['prov_5', 'prov_4', 'prov_1']);
  });

  it('removes a Server’s runs with it', () => {
    const { row, server } = setup(f);
    f.store.provisionRuns.put(row('prov_1'));
    f.store.servers.remove(server.id);
    expect(f.store.provisionRuns.get('prov_1')).toBeNull();
    expect(() => f.store.provisionRuns.put(row('prov_2'))).toThrow();
  });

  it('keeps a provisioning step’s job as a server job', () => {
    const { server } = setup(f);
    const job: StoredServerJob = {
      job: {
        jobId: 'job_p1',
        serverId: server.id,
        serverName: 'web-1',
        area: 'provision',
        action: 'apply',
        projectId: null,
        environmentKey: null,
        state: 'running',
        startedAt: '2026-10-27T09:00:00.000Z',
        finishedAt: null,
        failedStep: null,
        reverted: false,
        steps: [],
        changeSet: { ...changeSet(server.id), request: { area: 'provision', step: 'base' } },
        error: null,
        failedTail: null,
        guardDeadline: null,
      },
      runDir: '/root/.app/jobs/job_p1',
    };
    f.store.serverJobs.put(job);
    expect(f.store.serverJobs.get('job_p1')).toEqual(job);
  });
});

describe('the provisioning migration', () => {
  it('keeps every server job, in the order first put, and takes a provisioning step’s', () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys = ON');
      const at = MIGRATIONS.findIndex((m) => m.version === 19);
      migrate(db, MIGRATIONS.slice(0, at));
      db.prepare("INSERT INTO servers (id, data, created_at) VALUES ('s1', '{}', '2026-10-27')").run();
      const job = db.prepare(
        `INSERT INTO server_jobs (id, server_id, server_name, area, action, state, steps_json, change_set_json, run_dir,
           started_at) VALUES (?, 's1', 'web-1', ?, 'apply', 'succeeded', '[]', '{}', '/root/.x/jobs/j', ?)`,
      );
      job.run('job_b', 'site', '2026-10-27T09:00:00.000Z');
      job.run('job_a', 'tls', '2026-10-27T09:00:00.000Z');
      expect(() => job.run('job_p', 'provision', '2026-10-27T09:01:00.000Z')).toThrow(/CHECK/);
      migrate(db);
      job.run('job_p', 'provision', '2026-10-27T09:01:00.000Z');
      const rows = db.prepare('SELECT id, area FROM server_jobs ORDER BY started_at, rowid').all();
      expect(rows).toEqual([
        { id: 'job_b', area: 'site' },
        { id: 'job_a', area: 'tls' },
        { id: 'job_p', area: 'provision' },
      ]);
      // Its foreign key still cascades.
      db.prepare("DELETE FROM servers WHERE id = 's1'").run();
      expect(db.prepare('SELECT count(*) AS n FROM server_jobs').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
});

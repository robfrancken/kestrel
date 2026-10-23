import type { ServerDraft, ServerJobState } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { StoredServerJob } from '#core/store/types';
import { STORES, useStore, type StoreFixture } from '../../store/fixtures';
import { changeSet } from './fixtures';

// Deploy Phase 2 plan §2 choice 8: this machine's Server change jobs, in both stores. Jobs go with their Server, keep
// their Project's id, page newest first as summaries, and prune to a limit per Server that spares unfinished jobs.

const draft: ServerDraft = {
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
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
  const row = (jobId: string, state: ServerJobState = 'succeeded', serverId = server.id): StoredServerJob => {
    minute++;
    return {
      job: {
        jobId,
        serverId,
        serverName: 'web-1',
        area: 'tls',
        action: 'issue',
        projectId: 'p1',
        environmentKey: 'staging',
        state,
        startedAt: `2026-10-23T09:${String(minute).padStart(2, '0')}:00.000Z`,
        finishedAt: null,
        failedStep: null,
        reverted: false,
        steps: [
          { id: 'lock', state: 'ok', startedAt: '2026-10-23T09:00:00.000Z', durationMs: 4, exitCode: 0 },
        ],
        changeSet: changeSet(serverId),
        error: null,
        failedTail: null,
        guardDeadline: null,
      },
      runDir: `/home/deploy/.app/jobs/${jobId}`,
    };
  };
  return { server, other, row };
}

const jobIds = (page: { jobs: { jobId: string }[] } | null): string[] => page?.jobs.map((j) => j.jobId) ?? [];

describe.each(STORES)('%s store: server jobs', (_name, make) => {
  const f = useStore(make);

  it('puts, replaces and reads a job whole, with its run folder', () => {
    const { row } = setup(f);
    const first = row('j1', 'running');
    f.store.serverJobs.put(first);
    expect(f.store.serverJobs.get('j1')).toEqual(first);
    const reverted: StoredServerJob = {
      ...first,
      job: {
        ...first.job,
        state: 'reverted',
        reverted: true,
        failedStep: 'validate',
        finishedAt: '2026-10-23T09:05:00.000Z',
        failedTail: 'nginx: [emerg] unknown directive\n',
        error: {
          code: 'INVALID_INPUT',
          message: 'A file changed',
          retryable: false,
          data: { reason: 'changedSincePlan' },
        },
        guardDeadline: '2026-10-23T09:07:00.000Z',
      },
    };
    f.store.serverJobs.put(reverted);
    expect(f.store.serverJobs.get('j1')).toEqual(reverted);
    expect(f.store.serverJobs.get('nope')).toBeNull();
  });

  it('pages a Server’s jobs newest first as summaries, and says when a cursor is gone', () => {
    const { server, other, row } = setup(f);
    const rows = ['j1', 'j2', 'j3'].map((id) => row(id));
    for (const stored of rows) f.store.serverJobs.put(stored);
    f.store.serverJobs.put(row('o1', 'succeeded', other.id));
    const first = f.store.serverJobs.list(server.id, { limit: 2 });
    expect(jobIds(first)).toEqual(['j3', 'j2']);
    expect(first?.more).toBe(true);
    expect(first?.jobs[0]).toEqual({
      jobId: 'j3',
      serverId: server.id,
      serverName: 'web-1',
      area: 'tls',
      action: 'issue',
      projectId: 'p1',
      environmentKey: 'staging',
      state: 'succeeded',
      startedAt: rows[2]?.job.startedAt,
      finishedAt: null,
      failedStep: null,
      reverted: false,
    });
    const second = f.store.serverJobs.list(server.id, { after: 'j2', limit: 2 });
    expect(jobIds(second)).toEqual(['j1']);
    expect(second?.more).toBe(false);
    expect(f.store.serverJobs.list(server.id, { after: 'o1', limit: 2 })).toBeNull();
    expect(f.store.serverJobs.list(server.id, { after: 'nope', limit: 2 })).toBeNull();
  });

  it('finds unfinished jobs oldest first, and prunes a Server to its newest, sparing them', () => {
    const { server, other, row } = setup(f);
    f.store.serverJobs.put(row('j1', 'detached'));
    f.store.serverJobs.put(row('j2', 'running'));
    for (const id of ['j3', 'j4', 'j5']) f.store.serverJobs.put(row(id, 'failed'));
    f.store.serverJobs.put(row('o1', 'succeeded', other.id));
    expect(f.store.serverJobs.unfinished().map((r) => r.job.jobId)).toEqual(['j1', 'j2']);
    expect(f.store.serverJobs.prune(server.id, 2)).toBe(1);
    expect(jobIds(f.store.serverJobs.list(server.id, { limit: 10 }))).toEqual(['j5', 'j4', 'j2', 'j1']);
    expect(jobIds(f.store.serverJobs.list(other.id, { limit: 10 }))).toEqual(['o1']);
  });

  it('removes jobs with their Server, and refuses one of an unknown Server', () => {
    const { server, row } = setup(f);
    f.store.serverJobs.put(row('j1'));
    f.store.servers.remove(server.id);
    expect(f.store.serverJobs.get('j1')).toBeNull();
    expect(() => f.store.serverJobs.put(row('j2', 'running', 'nope'))).toThrow();
  });
});

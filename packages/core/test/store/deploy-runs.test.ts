import { describe, expect, it } from 'vitest';

import type { StoredDeployRun } from '#core/store/types';
import { data, draft, setup } from './deploy-fixtures';
import { STORES, useStore } from './fixtures';

// Deploy applet design §3.9: this machine's deploy runs, in both stores. Runs go with their Project, keep their
// Server's name once the Server is gone, page newest first, and prune to a limit that spares unfinished runs.

const ids = (runs: StoredDeployRun[]): string[] => runs.map((r) => r.run.deployId);

describe.each(STORES)('%s store: deploy runs', (_name, make) => {
  const f = useStore(make);

  it('puts, replaces and reads a run whole', () => {
    const { row } = setup(f);
    const first = row('d1', { state: 'preparing' });
    f.store.deployRuns.put(first);
    expect(f.store.deployRuns.get('d1')).toEqual(first);
    const failed: StoredDeployRun = {
      ...first,
      run: {
        ...first.run,
        state: 'failed',
        live: false,
        failedStep: 'build:1',
        failedTail: 'npm ERR! code 1\n',
        error: { code: 'TOOL_FAILED', message: 'build:1 exited with code 1', retryable: false },
      },
      migrations: { status: 'none', driver: null, pending: [], tableMissing: false, error: null },
    };
    f.store.deployRuns.put(failed);
    expect(f.store.deployRuns.get('d1')).toEqual(failed);
    expect(f.store.deployRuns.get('nope')).toBeNull();
  });

  it('pages newest first, per environment, and says when a cursor is gone', () => {
    const { project, row } = setup(f);
    for (const id of ['d1', 'd2', 'd3']) f.store.deployRuns.put(row(id));
    f.store.deployRuns.put(row('p1', { environmentKey: 'production' }));
    const first = f.store.deployRuns.list(project.id, { limit: 2 });
    expect(first && ids(first.runs)).toEqual(['p1', 'd3']);
    expect(first?.more).toBe(true);
    const second = f.store.deployRuns.list(project.id, { after: 'd3', limit: 2 });
    expect(second && ids(second.runs)).toEqual(['d2', 'd1']);
    expect(second?.more).toBe(false);
    const staging = f.store.deployRuns.list(project.id, { environmentKey: 'staging', limit: 10 });
    expect(staging && ids(staging.runs)).toEqual(['d3', 'd2', 'd1']);
    expect(
      f.store.deployRuns.list(project.id, { environmentKey: 'staging', after: 'p1', limit: 2 }),
    ).toBeNull();
    expect(f.store.deployRuns.list(project.id, { after: 'nope', limit: 2 })).toBeNull();
  });

  it('keeps runs that started in the same instant in the order they were put', () => {
    const { project, row } = setup(f);
    const a = row('a');
    f.store.deployRuns.put(a);
    f.store.deployRuns.put({ ...row('b'), run: { ...row('b').run, startedAt: a.run.startedAt } });
    expect(ids(f.store.deployRuns.list(project.id, { limit: 5 })?.runs ?? [])).toEqual(['b', 'a']);
  });

  it('finds unfinished runs and the last successful deploy', () => {
    const { project, row } = setup(f);
    f.store.deployRuns.put(row('d1'));
    f.store.deployRuns.put(row('d2', { state: 'running' }));
    f.store.deployRuns.put(row('r1', { kind: 'rollback' }));
    f.store.deployRuns.put(row('d3', { state: 'failed' }));
    f.store.deployRuns.put(row('d4', { state: 'awaitingApproval' }));
    expect(ids(f.store.deployRuns.unfinished())).toEqual(['d2', 'd4']);
    expect(f.store.deployRuns.lastSucceeded(project.id, 'staging')?.run.deployId).toBe('d1');
    expect(f.store.deployRuns.lastSucceeded(project.id, 'production')).toBeNull();
  });

  it('prunes a Project to its newest runs, sparing unfinished ones', () => {
    const { project, row } = setup(f);
    f.store.deployRuns.put(row('d1', { state: 'detached' }));
    for (const id of ['d2', 'd3', 'd4']) f.store.deployRuns.put(row(id));
    expect(f.store.deployRuns.prune(project.id, 2)).toBe(1);
    expect(ids(f.store.deployRuns.list(project.id, { limit: 10 })?.runs ?? [])).toEqual(['d4', 'd3', 'd1']);
  });

  it('removes runs with their Project, and keeps them without their Server', () => {
    const { project, server, row } = setup(f);
    f.store.deployRuns.put(row('d1'));
    f.store.servers.remove(server.id);
    expect(f.store.deployRuns.get('d1')?.run).toMatchObject({ serverId: null, serverName: 'web-1' });
    f.store.projects.remove(project.id);
    expect(f.store.deployRuns.get('d1')).toBeNull();
  });

  it('keeps each Server’s leg of a run on several, and reads a run on one with none', () => {
    const { server, row } = setup(f);
    const second = f.store.servers.insert({ ...draft, name: 'web-2', host: 'web-2.example.com' });
    const leg = (serverId: string, serverName: string, migrate: boolean) => ({
      serverId,
      serverName,
      migrate,
      state: 'succeeded' as const,
      releaseId: '20261020-104212-aaaaaaa',
      previousReleaseId: '20261019-090000-bbbbbbb',
      sha: 'a'.repeat(40),
      failedStep: null,
      revertedTo: null,
      live: true,
      steps: [],
    });
    const base = row('d1', { state: 'failed' });
    const fleet: StoredDeployRun = {
      ...base,
      run: {
        ...base.run,
        serverCount: 2,
        partial: true,
        servers: [
          leg(server.id, 'web-1', true),
          {
            ...leg(second.id, 'web-2', false),
            state: 'reverted',
            live: false,
            revertedTo: '20261019-090000-bbbbbbb',
          },
        ],
      },
    };
    f.store.deployRuns.put(fleet);
    expect(f.store.deployRuns.get('d1')).toEqual(fleet);
    f.store.deployRuns.put(row('d2'));
    expect(f.store.deployRuns.get('d2')?.run).toMatchObject({ servers: [], serverCount: 1, partial: false });
  });

  it('keeps the release gates a run was approved on, and reads a run without any as having none (WP 15.8)', () => {
    const { row } = setup(f);
    const gated: StoredDeployRun = {
      ...row('d1'),
      gates: [{ gate: 'review', mode: 'required', state: 'unknown', overridden: true, reason: 'Hotfix' }],
    };
    f.store.deployRuns.put(gated);
    expect(f.store.deployRuns.get('d1')).toEqual(gated);
    f.store.deployRuns.put({ ...row('d2'), gates: [] });
    expect(f.store.deployRuns.get('d2')?.gates ?? []).toEqual([]);
  });

  it('lists this machine’s newest runs across Projects', () => {
    const { row } = setup(f);
    const blog = f.store.projects.insert({ rootPath: '/work/blog', data: { ...data, name: 'blog' } });
    f.store.deployRuns.put(row('a1'));
    const other = row('b1');
    f.store.deployRuns.put({ ...other, run: { ...other.run, projectId: blog.id } });
    f.store.deployRuns.put(row('a2'));
    expect(ids(f.store.deployRuns.recent(2))).toEqual(['a2', 'b1']);
    expect(ids(f.store.deployRuns.recent(10))).toEqual(['a2', 'b1', 'a1']);
  });

  it('refuses a run of an unknown Project', () => {
    const { row } = setup(f);
    const orphan = row('d1');
    expect(() => f.store.deployRuns.put({ ...orphan, run: { ...orphan.run, projectId: 'nope' } })).toThrow();
  });
});

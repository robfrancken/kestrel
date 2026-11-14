import type { SmokeRun } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { setup } from './deploy-fixtures';
import { STORES, useStore } from './fixtures';

// Deploy Phase 4 plan §3.1.2 (DEPLOY-38): a deploy's smoke runs, in both stores. A run is kept whole, lists newest
// first per environment, prunes to the newest few of an environment, and goes with its deploy run.

describe.each(STORES)('%s store: deploy smoke runs', (_name, make) => {
  const f = useStore(make);

  function runs() {
    const { row, project } = setup(f);
    f.store.deployRuns.put(row('d1'));
    let minute = 0;
    const smoke = (smokeRunId: string, patch: Partial<SmokeRun> = {}): SmokeRun => {
      minute++;
      return {
        smokeRunId,
        deployId: 'd1',
        projectId: project.id,
        environmentKey: 'staging',
        trigger: 'user',
        state: 'passed',
        startedAt: `2026-10-28T10:${String(minute).padStart(2, '0')}:00.000Z`,
        finishedAt: `2026-10-28T10:${String(minute).padStart(2, '0')}:30.000Z`,
        passed: 1,
        failed: 0,
        errors: 0,
        skipped: 0,
        checks: [
          {
            id: 'users',
            name: 'Users answer',
            kind: 'sql',
            status: 'passed',
            ms: 12,
            reason: null,
            rows: 1,
            value: 3,
            matched: true,
            errorCode: null,
          },
        ],
        ...patch,
      };
    };
    return { project, smoke };
  }

  it('keeps a run whole, replaces it, and lists the environment’s newest first without their checks', () => {
    const { project, smoke } = runs();
    const first = smoke('s1', { state: 'running', finishedAt: null, passed: 0, checks: [] });
    f.store.deploySmokeRuns.put(first);
    const done = { ...first, state: 'passed' as const, passed: 1, checks: smoke('x').checks };
    f.store.deploySmokeRuns.put(done);
    f.store.deploySmokeRuns.put(smoke('s2'));

    expect(f.store.deploySmokeRuns.get('s1')).toEqual(done);
    const listed = f.store.deploySmokeRuns.list(project.id, 'staging', 10);
    expect(listed.map((run) => run.smokeRunId)).toEqual(['s2', 's1']);
    expect(listed[0]).not.toHaveProperty('checks');
    expect(f.store.deploySmokeRuns.list(project.id, 'production', 10)).toEqual([]);
  });

  it('prunes to the environment’s newest, and goes with its deploy run', () => {
    const { project, smoke } = runs();
    for (const id of ['s1', 's2', 's3']) f.store.deploySmokeRuns.put(smoke(id));
    expect(f.store.deploySmokeRuns.prune(project.id, 'staging', 2)).toBe(1);
    expect(f.store.deploySmokeRuns.get('s1')).toBeNull();

    f.store.projects.remove(project.id);
    expect(f.store.deploySmokeRuns.get('s3')).toBeNull();
  });
});

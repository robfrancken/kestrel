import type { ProvisionRun, ServerJob } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createJobRecorder } from '#core/applets/deploy/jobs/records';
import { createProvisionRecorder } from '#core/applets/deploy/provision/records';
import { withEnvironment } from '#core/applets/deploy/timeline';
import type { NotificationInput } from '#core/notifications/service';
import { createMemoryStore } from '#core/store/memory';
import { recordingLogger } from '../runtime/fakes';

// A server job's and a provisioning run's notification name the Server and, when there is one, the Project environment
// it was for, by the names the user gave them (UI clarity audit 2).

function setup() {
  const store = createMemoryStore();
  const { id: projectId } = store.projects.insert({
    rootPath: '/tmp/shop',
    data: {
      name: 'Shop',
      color: null,
      environments: [{ key: 'staging', name: 'Staging', tag: 'staging' }],
      detected: {
        laravel: true,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
      },
      lastGoodFile: null,
    },
  });
  const posted: NotificationInput[] = [];
  const deps = {
    timeline: { append: (input: unknown) => input as never },
    notifications: { post: (input: NotificationInput) => (posted.push(input), input as never) },
    store,
    logger: recordingLogger(),
  };
  return { store, projectId, posted, deps };
}

const job = (fields: Partial<ServerJob>): ServerJob =>
  ({
    jobId: 'job_1',
    serverId: 'srv_1',
    serverName: 'web-1',
    area: 'tls',
    action: 'issue',
    state: 'succeeded',
    projectId: null,
    environmentKey: null,
    changeSet: { rung: { rung: 'confirm', source: 'default', team: null }, operations: [] },
    ...fields,
  }) as ServerJob;

const run = (fields: Partial<ProvisionRun>): ProvisionRun =>
  ({
    provisionId: 'prv_1',
    serverId: 'srv_1',
    serverName: 'web-1',
    state: 'succeeded',
    startedAt: '2026-11-12T09:00:00.000Z',
    projectId: null,
    environmentKey: null,
    failedModule: null,
    modules: [],
    error: null,
    ...fields,
  }) as unknown as ProvisionRun;

describe('deploy notification names', () => {
  it('adds a Project environment by its Project and environment names, and nothing it can’t find', () => {
    const { store, projectId } = setup();
    expect(withEnvironment(store, 'web-1', projectId, 'staging')).toBe('web-1 · Shop · Staging');
    expect(withEnvironment(store, 'web-1', projectId, 'production')).toBe('web-1');
    expect(withEnvironment(store, 'web-1', 'gone', 'staging')).toBe('web-1');
    expect(withEnvironment(store, 'web-1', null, null)).toBe('web-1');
  });

  it('a server job names its Server and its environment', () => {
    const t = setup();
    const record = createJobRecorder(t.deps);
    record(job({ projectId: t.projectId, environmentKey: 'staging' }));
    record(job({ area: 'firewall', action: 'apply' }));
    expect(t.posted.map((n) => [n.title, n.body])).toEqual([
      ['Changes to web-1 applied', 'tls issue · web-1 · Shop · Staging'],
      ['Changes to web-1 applied', 'firewall apply · web-1'],
    ]);
  });

  it('a provisioning run names its Server and its environment', () => {
    const t = setup();
    const recorder = createProvisionRecorder({ ...t.deps, now: () => new Date('2026-11-12T09:01:00.000Z') });
    const rung = { rung: 'confirm', source: 'default', team: null } as const;
    recorder.finished(run({ projectId: t.projectId, environmentKey: 'staging' }), rung);
    recorder.finished(run({}), rung);
    expect(t.posted.map((n) => [n.title, n.body])).toEqual([
      ['Provisioning web-1 finished', 'provision · web-1 · Shop · Staging'],
      ['Provisioning web-1 finished', 'provision · web-1'],
    ]);
  });
});

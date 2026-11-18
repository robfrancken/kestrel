import { DeployTimelineDataSchema, isSecretKeyName, type DeployRun } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createDeployRecorder, timelineData } from '#core/applets/deploy/timeline';
import { recordingLogger } from '../../runtime/fakes';

// What a run leaves in the Project (deploy applet design §3.9): timeline data with ids and names only, and
// notifications that never fail a run.

const run: DeployRun = {
  deployId: 'dep_1',
  projectId: 'p1',
  environmentKey: 'production',
  kind: 'deploy',
  strategy: 'releases',
  serverId: 's1',
  serverName: 'web-1',
  path: '/var/www/shop',
  branch: 'main',
  sha: 'a'.repeat(40),
  commitSubject: 'x'.repeat(1000),
  releaseId: '20261020-104212-aaaaaaa',
  state: 'failed',
  startedAt: '2026-10-20T10:00:00.000Z',
  finishedAt: '2026-10-20T10:01:12.000Z',
  failedStep: 'build:2',
  revertedTo: null,
  live: false,
  serverCount: 1,
  partial: false,
  servers: [],
  ref: 'main',
  previousReleaseId: null,
  approvalId: 'apr_1',
  steps: [],
  plan: null,
  failedTail: 'DB_PASSWORD=hunter2\n'.repeat(500),
  error: { code: 'TOOL_FAILED', message: 'build:2 exited with code 2', retryable: false },
};

const keys = (value: unknown): string[] =>
  typeof value === 'object' && value !== null
    ? Object.entries(value).flatMap(([key, item]) => [key, ...keys(item)])
    : [];

const silent = recordingLogger();

describe('the deploy timeline', () => {
  it('records ids and names only: no secret-looking key, no output, at most 16 KiB', () => {
    const data = timelineData(run);
    expect(DeployTimelineDataSchema.parse(data)).toEqual(data);
    expect(keys(data).filter(isSecretKeyName)).toEqual([]);
    expect(JSON.stringify(data)).not.toContain('hunter2');
    expect(Buffer.byteLength(JSON.stringify(data))).toBeLessThanOrEqual(16 * 1024);
    expect(data).toMatchObject({ durationMs: 72_000, failedStep: 'build:2', migrations: null });
  });

  it('names every Server of a run on several (deploy Phase 2 plan §3.7)', () => {
    const leg = (serverId: string, serverName: string, migrate: boolean) => ({
      serverId,
      serverName,
      migrate,
      state: 'failed' as const,
      releaseId: null,
      previousReleaseId: null,
      sha: null,
      failedStep: null,
      revertedTo: null,
      live: false,
      steps: [],
    });
    const fleet = { ...run, serverCount: 2, servers: [leg('s1', 'web-1', true), leg('s2', 'web-2', false)] };
    const data = timelineData(fleet);
    expect(DeployTimelineDataSchema.parse(data)).toEqual(data);
    expect(data.servers).toEqual(['web-1', 'web-2']);
    expect(timelineData(run)).not.toHaveProperty('servers');
    const appended: Array<{ summary: string }> = [];
    const posted: Array<{ body: string }> = [];
    const recorder = createDeployRecorder({
      timeline: { append: (input) => (appended.push(input), input) as never },
      notifications: { post: (input) => (posted.push(input), input) as never },
      logger: silent,
    });
    const labels = { project: 'shop', linkProject: 'shop', environment: 'Production' };
    recorder.finished(fleet, labels);
    recorder.notify(fleet, labels, 'failed');
    expect(appended[0]?.summary).toBe('deploy main@aaaaaaa · web-1, web-2:/var/www/shop');
    expect(posted[0]?.body).toBe('deploy main@aaaaaaa · web-1, web-2:/var/www/shop');
  });

  it('appends start and finish entries and posts notifications, never failing the run', () => {
    const appended: unknown[] = [];
    const posted: Array<{ title: string; level: string }> = [];
    const recorder = createDeployRecorder({
      timeline: {
        append: (input) =>
          (appended.push(input), { ...input, id: 'e', at: '', actor: { kind: 'user' } }) as never,
      },
      notifications: { post: (input) => (posted.push(input), input) as never },
      logger: silent,
    });
    const labels = { project: 'shop', linkProject: 'shop', environment: 'Production' };
    recorder.started({ ...run, state: 'running', finishedAt: null }, labels);
    recorder.finished(run, labels);
    recorder.notify(run, labels, 'failed');
    recorder.notify({ ...run, kind: 'rollback' }, labels, 'waiting');
    expect(appended).toMatchObject([
      {
        kind: 'deploy',
        outcome: null,
        targetRef: 'dep_1',
        summary: `deploy main@aaaaaaa · web-1:/var/www/shop`,
      },
      { kind: 'deploy', outcome: 'failed', targetRef: 'dep_1' },
    ]);
    expect(posted.map((p) => [p.level, p.title])).toEqual([
      ['error', "Deploy to shop · Production failed at 'build 2'"],
      ['info', 'Rollback of shop · Production is ready for your approval'],
    ]);

    const failing = createDeployRecorder({
      timeline: {
        append: () => {
          throw new Error('gone');
        },
      },
      notifications: {
        post: () => {
          throw new Error('gone');
        },
      },
      logger: silent,
    });
    expect(() => {
      failing.finished(run, labels);
      failing.notify(run, labels, 'finished');
    }).not.toThrow();
  });
});

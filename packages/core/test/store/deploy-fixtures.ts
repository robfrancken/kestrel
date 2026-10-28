import type { DeployRunState, ServerDraft } from '@suite/contracts';

import type { ProjectRecordData, StoredDeployRun } from '#core/store/types';
import type { StoreFixture } from './fixtures';

// A Project with a staging environment, its Server, and deploy runs a minute apart, for the stores' deploy tests.

export const data: ProjectRecordData = {
  name: 'shop',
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
};

export const draft: ServerDraft = {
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

export function setup(f: StoreFixture) {
  const project = f.store.projects.insert({ rootPath: '/work/shop', data });
  const server = f.store.servers.insert(draft);
  let minute = 0;
  const row = (
    deployId: string,
    patch: { state?: DeployRunState; environmentKey?: string; kind?: 'deploy' | 'rollback' } = {},
  ): StoredDeployRun => {
    minute++;
    return {
      run: {
        deployId,
        projectId: project.id,
        environmentKey: patch.environmentKey ?? 'staging',
        kind: patch.kind ?? 'deploy',
        strategy: 'releases',
        serverId: server.id,
        serverName: 'web-1',
        path: '/var/www/shop',
        branch: 'main',
        sha: 'a'.repeat(40),
        commitSubject: 'Fix checkout',
        releaseId: '20261020-104212-aaaaaaa',
        state: patch.state ?? 'succeeded',
        startedAt: `2026-10-20T10:${String(minute).padStart(2, '0')}:00.000Z`,
        finishedAt: null,
        failedStep: null,
        revertedTo: null,
        live: true,
        serverCount: 1,
        partial: false,
        servers: [],
        ref: 'main',
        previousReleaseId: null,
        approvalId: 'apr_1',
        steps: [
          {
            id: 'build:1',
            stage: 'prepare',
            command: 'composer install',
            state: 'ok',
            startedAt: null,
            durationMs: 5,
            exitCode: 0,
          },
        ],
        failedTail: null,
        error: null,
      },
      planHash: 'f'.repeat(64),
      migrations: null,
      recipe: '{"build":["composer install"]}',
    };
  };
  return { project, server, row };
}

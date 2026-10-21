import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import type { DeployRun, DeployRunState } from '@suite/contracts';
import { createCoreClient, createMainClient, createMainServer, createMemoryPair } from '@suite/rpc';
import { afterAll, describe, expect, it } from 'vitest';

import { createMemoryStore, silentLogger, startCore } from '#core/index';
import { projectFilePath } from '#core/projects/file';
import { grantProjectFolder } from '../runtime/fakes';
import { credential } from './live';

// One deploy through the deploy service and WP 15.2's runner, against the test environment's php-app container over
// real SSH (deploy applet design §5; test/env/README.md, "PHP app server"): main's approval of the recipe, the checks,
// prepare and activate on an `allow` rung, the server's releases and history, and the log. It deploys the fixture
// repository's main branch into its own /srv/deploy/<id>, with no shared files, migrations or health check.

const GENERATED_DIR = process.env['SUITE_TEST_ENV_HOME']?.trim() || path.join(homedir(), '.suite-test-env');
const KEY = path.join(GENERATED_DIR, 'ssh', 'id_ed25519');

const dirs: string[] = [];
const store = createMemoryStore();
const [mainClient, mainServer] = createMemoryPair();
const programs: unknown[] = [];
createMainServer({
  handlers: {
    'main.confirmProgram': (params) => {
      programs.push(params);
      return { confirmed: true };
    },
  },
}).connect(mainServer);
const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-deploy-int-'));
dirs.push(dataDir);
const core = startCore({
  parentPort: null,
  paths: { dataDir, tempDir: dataDir, logsDir: dataDir },
  store,
  logger: silentLogger,
  main: createMainClient(mainClient),
  validateResults: true,
});
const [transport, port] = createMemoryPair();
core.connect(port);
const client = createCoreClient(transport, { windowId: 'w1', validateResults: true });
// The person at the window: trusts php-app's host key once.
client.on('prompt.request', (prompt) => {
  if (prompt.kind === 'hostKey')
    void client.prompts.respond({
      promptId: prompt.promptId,
      response: { kind: 'hostKey', decision: 'acceptAndSave' },
    });
});

afterAll(() => {
  core.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function reach(deployId: string, state: DeployRunState, timeoutMs = 120_000): Promise<DeployRun> {
  const started = Date.now();
  for (;;) {
    const run = await client.deploy.runs.get({ deployId });
    if (run.state === state) return run;
    if (Date.now() - started > timeoutMs || ['failed', 'cancelled', 'discarded'].includes(run.state))
      throw new Error(`Deploy ${deployId} is ${run.state}, not ${state}: ${JSON.stringify(run.error)}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe('the deploy service on php-app', () => {
  it('approves the recipe, checks the server, deploys and reads back the release, history and log', async () => {
    const id = `d${randomBytes(5).toString('hex')}`;
    const deployPath = `/srv/deploy/${id}`;
    const root = mkdtempSync(path.join(tmpdir(), 'suite-deploy-int-project-'));
    dirs.push(root);
    grantProjectFolder(store, root);
    store.savedPathGrants.put({
      kind: 'key',
      path: realpathSync(KEY),
      chosen: KEY,
      folderId: null,
      chosenAt: new Date().toISOString(),
    });
    mkdirSync(path.dirname(projectFilePath(root)), { recursive: true });
    writeFileSync(
      projectFilePath(root),
      JSON.stringify({
        version: 1,
        name: 'shop',
        environments: [{ key: 'dev', name: 'Dev', tag: 'development' }],
        deploy: {
          recipe: {
            strategy: 'releases',
            repository: '/srv/git/app.git',
            shared: [],
            build: ['test -f composer.json && echo "built $DEPLOY_COMMIT"'],
            migrate: null,
          },
          environments: { dev: { path: deployPath, branch: 'main' } },
        },
      }),
    );
    const { id: projectId } = await client.projects.create({ rootPath: root });
    const server = await client.servers.create({
      draft: {
        name: 'php-app',
        host: '127.0.0.1',
        port: 22023,
        user: credential('SUITE_SSH_USER'),
        auth: 'key',
        keyPath: KEY,
        jumpHosts: [],
        environment: 'development',
        color: null,
        secretPolicy: 'store',
      },
    });
    await client.projects.link({
      projectId,
      environmentKey: 'dev',
      applet: 'shared',
      kind: 'server',
      targetId: server.id,
    });
    const dev = { projectId, environmentKey: 'dev' };

    await client.deploy.recipe.approve(dev);
    expect(programs).toHaveLength(1);

    const checks = Object.fromEntries((await client.deploy.inspect(dev)).map((c) => [c.id, c]));
    expect(checks['ssh']?.status).toBe('ok');
    expect(checks['git']?.status).toBe('ok');
    expect(checks['repository']?.status).toBe('ok');
    expect(checks['lock']).toMatchObject({ status: 'ok' });

    const { deployId } = await client.deploy.start(dev);
    const run = await reach(deployId, 'succeeded');
    expect(run).toMatchObject({ live: true, branch: 'main', failedStep: null });
    expect(run.steps.every((step) => step.state === 'ok')).toBe(true);
    expect(run.plan?.migrations.status).toBe('none');

    const { current, releases, history } = await client.deploy.releases.list(dev);
    expect(current).toBe(run.releaseId);
    expect(releases.items[0]).toMatchObject({
      releaseId: run.releaseId,
      sha: run.sha,
      deployId,
      current: true,
    });
    expect(history.items[0]).toMatchObject({ deployId, outcome: 'succeeded' });

    const log = await client.deploy.runs.log({ deployId, offset: 0 });
    expect(log.complete).toBe(true);
    expect(log.text).toContain(`built ${run.sha ?? ''}`);
  }, 180_000);
});

import { execFile } from 'node:child_process';
import { cpSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import type { CoreClient } from '@suite/rpc';

import { expect, reloadApp, test, waitForWelcome } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import { pagesFor } from '../pages';
import { databaseEndpoint, draft, saveConnection } from '../seed/connections';
import { querySql } from '../seed/fixtures';
import { closeApp, launchWith, userFolder } from './helpers';

// Cloud tunnels (WP 5.19 PR 9, plan §3.11). The SSM case runs the app with the core's fake AWS CLI and Session Manager
// plugin first on its PATH, so the core finds them there as it would the real tools, and forwards to the test
// environment's Postgres. The fakes are copied into the test's own folder, so `pgrep` sees only this test's processes.
// The kind case uses the real kubectl against a kind cluster made for it, with its own kubeconfig file, so the user's
// ~/.kube/config is never touched. Live AWS, EKS and Azure are the manual checks in e2e/manual-checks.yaml.

const run = promisify(execFile);

/** The core's cloud tool fakes (POSIX Node scripts) and the module they share. */
const FAKES = path.resolve(__dirname, '../../packages/core/test/tunnels/fixtures');
/** The kind test's Postgres Deployment and Service (password `suite`). */
const KIND_POSTGRES = path.resolve(
  __dirname,
  '../../packages/core/test/integration/kubernetes/postgres.yaml',
);

const TARGET = 'i-0123456789abcdef0';
const REMOTE_HOST = 'db.internal.example';
const REGION = 'eu-west-1';

/** Copies the fakes under `folder` (the scripts are ES modules) and returns their bin folder, for PATH. */
function copyFakes(folder: string): string {
  cpSync(FAKES, folder, { recursive: true });
  writeFileSync(path.join(folder, 'package.json'), '{ "type": "module" }\n');
  return path.join(folder, 'bin');
}

/** The pids of processes whose command line names `folder`: none once pgrep exits 1. */
async function runningFrom(folder: string): Promise<string[]> {
  try {
    const { stdout } = await run('pgrep', ['-f', folder]);
    return stdout.split('\n').filter(Boolean);
  } catch (error) {
    if ((error as { code?: number }).code === 1) return [];
    throw error;
  }
}

async function connectionId(core: CoreClient, name: string): Promise<string> {
  const found = (await core.connections.list()).connections.find((c) => c.name === name);
  if (!found) throw new Error(`No connection "${name}".`);
  return found.id;
}

test.describe('an AWS SSM tunnel through the fakes', () => {
  test.use({ requires: ['postgres'] });
  test.skip(process.platform === 'win32', 'The cloud tool fakes are POSIX scripts.');

  test(
    'tests with the tunnel step, connects and queries, lists the SSM hosts, and leaves no tool running',
    { tag: ['@CLOUD-1', '@CLOUD-6', '@CLOUD-7', '@CLOUD-8'] },
    async ({ dataDir }) => {
      const endpoint = await databaseEndpoint('postgres');
      if (!endpoint) throw new Error('No postgres server configured.');
      test.skip(
        !['127.0.0.1', 'localhost', '::1'].includes(endpoint.host),
        'The fake plugin forwards only to this computer.',
      );
      const bin = copyFakes(path.join(dataDir, 'cloud'));
      const env = {
        PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}`,
        FAKE_CLOUD_UPSTREAM: `${endpoint.host}:${endpoint.port}`,
      };
      const name = 'shop-ssm';
      let running = await launchWith(path.join(dataDir, 'app'), { env });
      try {
        const core = reconnectingCoreClient(running.page);
        await core.ready;
        await saveConnection(
          core,
          draft('postgres', {
            name,
            host: REMOTE_HOST,
            port: 5432,
            user: endpoint.user,
            database: 'postgres',
            ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
            secrets: { dbPassword: endpoint.password },
            secretPolicy: { dbPassword: 'store' },
            tunnel: {
              kind: 'awsSsm',
              target: TARGET,
              remoteHost: REMOTE_HOST,
              remotePort: 5432,
              accessKeyId: null,
              profile: null,
              region: REGION,
            },
          }),
        );
        await reloadApp(running.page);
        const { welcome, explorer, shell } = pagesFor(running.page);

        // Test: the tunnel step names the route and its local port, and the test gets to Ready (CLOUD-8).
        const form = await welcome.edit(name);
        await form.test();
        await expect(
          form
            .testSteps()
            .filter({ hasText: `AWS SSM through ${TARGET} to ${REMOTE_HOST}:5432, on local port` }),
        ).toHaveAttribute('data-status', 'ok');
        await expect(form.testSteps().last()).toHaveAttribute('data-status', 'ok');
        await form.cancel();
        // The test's own tunnel is closed with it.
        await expect.poll(() => runningFrom(bin), { timeout: 10_000 }).toEqual([]);

        // Connect and query through the tunnel (CLOUD-1).
        await welcome.connect(name);
        await explorer.expectConnected(name);
        const id = await connectionId(core, name);
        expect(await querySql(core, id, 'SELECT 1')).toEqual([[1]]);
        expect((await runningFrom(bin)).length).toBeGreaterThan(0);

        // The ledger lists the hosts the AWS CLI is expected to reach, under the connection (CLOUD-7).
        const tunnelHosts = (await core.egress.ledger())
          .filter((row) => row.reason === 'tunnel')
          .map((row) => row.host);
        expect(tunnelHosts).toEqual(
          expect.arrayContaining([`ssm.${REGION}.amazonaws.com`, `ssmmessages.${REGION}.amazonaws.com`]),
        );

        // Closing the connection stops the tunnel's processes (CLOUD-6).
        await shell.runCommand('Close connection', 'connections.close');
        await waitForWelcome(running.page);
        await expect.poll(() => runningFrom(bin), { timeout: 10_000 }).toEqual([]);

        // So does quitting the app with the connection open.
        await welcome.connect(name);
        await explorer.expectConnected(name);
        expect(await querySql(core, id, 'SELECT 1')).toEqual([[1]]);
        expect((await runningFrom(bin)).length).toBeGreaterThan(0);
        core.close();
      } finally {
        await closeApp(running.app);
      }
      await expect.poll(() => runningFrom(bin), { timeout: 10_000 }).toEqual([]);

      // A new launch reopens the connection through a new tunnel.
      running = await launchWith(path.join(dataDir, 'app'), { env });
      try {
        const core = reconnectingCoreClient(running.page);
        await core.ready;
        const { welcome, explorer } = pagesFor(running.page);
        await welcome.connect(name);
        await explorer.expectConnected(name);
        expect(await querySql(core, await connectionId(core, name), 'SELECT 1')).toEqual([[1]]);
        core.close();
      } finally {
        await closeApp(running.app);
      }
      await expect.poll(() => runningFrom(bin), { timeout: 10_000 }).toEqual([]);
    },
  );
});

test.describe('a Kubernetes tunnel against kind', () => {
  test.use({ requires: ['kind'] });

  test(
    'port-forwards to a Postgres service, and reconnects after its pod is replaced',
    { tag: ['@CLOUD-2', '@CLOUD-6'] },
    async ({ page, core, pick }) => {
      // Making the cluster and pulling Postgres take minutes on a cold machine.
      test.setTimeout(900_000);
      const cluster = `suite-e2e-${process.pid}`;
      const kubeconfig = path.join(userFolder(), 'kubeconfig');
      const kubectl = (...args: string[]) =>
        run('kubectl', [`--kubeconfig=${kubeconfig}`, ...args], { timeout: 300_000 });
      await run('kind', ['create', 'cluster', `--name=${cluster}`, `--kubeconfig=${kubeconfig}`], {
        timeout: 300_000,
      });
      try {
        await kubectl('apply', `--filename=${KIND_POSTGRES}`);
        await kubectl('wait', '--for=condition=available', 'deployment/postgres', '--timeout=240s');

        // The kubeconfig is picked as a key file, as the form's Kubeconfig field does.
        await pick('key', [kubeconfig]);
        const name = 'shop-kind';
        await saveConnection(
          core,
          draft('postgres', {
            name,
            host: 'postgres.default.svc.cluster.local',
            port: 5432,
            user: 'postgres',
            database: 'postgres',
            secrets: { dbPassword: 'suite' },
            secretPolicy: { dbPassword: 'store' },
            tunnel: {
              kind: 'kubernetes',
              kubeconfig,
              context: `kind-${cluster}`,
              namespace: 'default',
              resource: { kind: 'service', name: 'postgres' },
              remotePort: 5432,
            },
          }),
        );
        await reloadApp(page);
        const { welcome, explorer, shell } = pagesFor(page);

        const form = await welcome.edit(name);
        await form.test();
        await expect(
          form.testSteps().filter({ hasText: 'kubectl port-forward service/postgres in default' }),
        ).toHaveAttribute('data-status', 'ok');
        await form.cancel();

        await welcome.connect(name);
        await explorer.expectConnected(name);
        const id = await connectionId(core, name);
        expect(await querySql(core, id, 'SELECT 1')).toEqual([[1]]);

        // The pod behind the service is replaced: the next query starts a new port-forward to the new pod.
        await kubectl('delete', 'pod', '--selector=app=postgres', '--wait=true');
        await kubectl('wait', '--for=condition=ready', 'pod', '--selector=app=postgres', '--timeout=240s');
        await expect
          .poll(() => querySql(core, id, 'SELECT 1').catch(() => null), { timeout: 120_000 })
          .toEqual([[1]]);

        await shell.runCommand('Close connection', 'connections.close');
        await waitForWelcome(page);
        await expect.poll(() => runningFrom(kubeconfig), { timeout: 10_000 }).toEqual([]);
      } finally {
        await run('kind', ['delete', 'cluster', `--name=${cluster}`, `--kubeconfig=${kubeconfig}`], {
          timeout: 300_000,
        }).catch(() => undefined);
      }
    },
  );
});

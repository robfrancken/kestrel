import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { postgresDescriptor } from '@suite/driver-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { kubeTunnelSpec } from '#core/tunnels/kubernetes';
import { startCloudTunnel, type CloudTunnel } from '#core/tunnels/supervisor';
import { cloudToolSearch, findCloudTool } from '#core/tunnels/tools';

// WP 5.19 §3.11 (Q15): a real Kubernetes port-forward against a kind cluster. The cluster's kubeconfig is a temporary
// file passed to every kubectl, so the user's ~/.kube/config is never touched. It opens a tunnel to a Postgres service,
// runs SELECT 1, deletes the pod, and runs SELECT 1 again through the restarted tunnel (acceptance 1). It needs kind,
// kubectl and Docker, and skips with its reason without them.

const run = promisify(execFile);
const CLUSTER = 'suite-519';

async function works(command: string, args: string[]): Promise<boolean> {
  try {
    await run(command, args, { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

const ready =
  (await works('kind', ['version'])) &&
  (await works('kubectl', ['version', '--client', '--output=json'])) &&
  (await works('docker', ['info']));

let temp = '';
let kubeconfig = '';
const kubectl = (...args: string[]) =>
  run('kubectl', [`--kubeconfig=${kubeconfig}`, ...args], { timeout: 300_000 });

describe.skipIf(!ready)('a Kubernetes tunnel against kind (needs kind, kubectl and Docker)', () => {
  let tunnel: CloudTunnel | null = null;

  beforeAll(async () => {
    temp = mkdtempSync(path.join(tmpdir(), 'suite-kind-'));
    kubeconfig = path.join(temp, 'kubeconfig');
    await run('kind', ['create', 'cluster', `--name=${CLUSTER}`, `--kubeconfig=${kubeconfig}`], {
      timeout: 300_000,
    });
    await kubectl('apply', `--filename=${path.join(import.meta.dirname, 'postgres.yaml')}`);
    await kubectl('wait', '--for=condition=available', 'deployment/postgres', '--timeout=240s');
  }, 300_000);

  afterAll(async () => {
    await tunnel?.close();
    await run('kind', ['delete', 'cluster', `--name=${CLUSTER}`, `--kubeconfig=${kubeconfig}`], {
      timeout: 300_000,
    }).catch(() => undefined);
    rmSync(temp, { recursive: true, force: true });
  }, 300_000);

  const selectOne = async (port: number): Promise<void> => {
    const session = await postgresDescriptor.connect(
      {
        host: '127.0.0.1',
        port,
        socketPath: null,
        user: 'postgres',
        password: 'suite',
        database: 'postgres',
        file: null,
        ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
        options: {},
        readOnly: false,
        applicationName: 'kind-test',
        connectTimeoutMs: 30_000,
        statementTimeoutMs: null,
      },
      AbortSignal.timeout(60_000),
    );
    const rows: unknown[][] = [];
    await session.execute('SELECT 1', {
      signal: AbortSignal.timeout(30_000),
      batchSize: 10,
      onColumns: () => undefined,
      onRows: (batch) => {
        rows.push(...batch);
        return Promise.resolve();
      },
    });
    await session.close();
    expect(rows).toEqual([[1]]);
  };

  it('runs SELECT 1 through kubectl port-forward, and again after the pod is replaced', async () => {
    const launch = findCloudTool(
      'kubectl',
      cloudToolSearch({
        'connections.awsCliPath': '',
        'connections.ssmPluginPath': '',
        'connections.kubectlPath': '',
        'connections.azCliPath': '',
        'connections.cloudSqlProxyPath': '',
      }),
    );
    if (!launch) throw new Error('kubectl was not found');
    tunnel = await startCloudTunnel(
      kubeTunnelSpec(
        {
          kind: 'kubernetes',
          kubeconfig,
          context: `kind-${CLUSTER}`,
          namespace: 'default',
          resource: { kind: 'service', name: 'postgres' },
          remotePort: 5432,
        },
        { launch, kubeconfig, connectionId: 'kind' },
      ),
      {
        tracked: { add: () => undefined, remove: () => undefined, list: () => [], clear: () => undefined },
        logger: {
          error: () => undefined,
          warn: () => undefined,
          info: () => undefined,
          debug: () => undefined,
        },
        socket: () => new net.Socket(),
        waitMs: 120_000,
        onEvent: () => undefined,
        signal: new AbortController().signal,
      },
    );
    await selectOne(tunnel.localPort);
    await kubectl('delete', 'pod', '--selector=app=postgres', '--wait=true');
    await kubectl('wait', '--for=condition=ready', 'pod', '--selector=app=postgres', '--timeout=240s');
    await selectOne(tunnel.localPort);
  }, 300_000);
});

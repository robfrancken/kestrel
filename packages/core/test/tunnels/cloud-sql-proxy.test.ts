import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { TrackedProcess, TrackedProcesses } from '#core/jobs/tracked';
import { cloudTunnelOf } from '#core/tunnels/cloud-tunnels';
import {
  cloudSqlHosts,
  cloudSqlProxySpec,
  cloudSqlTunnelOf,
  type CloudSqlProxyTunnel,
} from '#core/tunnels/cloud-sql-proxy';
import { startCloudTunnel, type CloudTunnel } from '#core/tunnels/supervisor';

// B10 (2.75.0): Google Cloud SQL IAM sign-in runs the user's own Cloud SQL Auth Proxy as a cloud tunnel, through the
// fake (`fixtures/bin/cloud-sql-proxy`) to a local echo server (FAKE_CLOUD_UPSTREAM). The proxy signs in itself, so the
// core holds no token: it only asks for the instance, the IP type and a free loopback port, and pipes to it.

const posix = process.platform !== 'win32';
const PROXY = path.join(import.meta.dirname, 'fixtures', 'bin', 'cloud-sql-proxy');
const TUNNEL: CloudSqlProxyTunnel = {
  kind: 'cloudSqlProxy',
  instance: 'shop-prod:europe-west4:shop-db',
  ipType: 'private',
};

let echo: net.Server;
let echoPort = 0;
let temp = '';
const tunnels: CloudTunnel[] = [];
const sockets: net.Socket[] = [];

beforeEach(async () => {
  echo = net.createServer((socket) => {
    socket.on('error', () => undefined);
    socket.pipe(socket);
  });
  await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
  echoPort = (echo.address() as net.AddressInfo).port;
  temp = mkdtempSync(path.join(tmpdir(), 'suite-cloud-sql-'));
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const tunnel of tunnels.splice(0)) await tunnel.close();
  await new Promise<void>((resolve) => echo.close(() => resolve()));
  rmSync(temp, { recursive: true, force: true });
});

const tracked = (): TrackedProcesses => {
  const rows: TrackedProcess[] = [];
  return {
    add: (row) => void rows.push(row),
    remove: (owner, pid) => {
      const at = rows.findIndex((row) => row.owner === owner && row.pid === pid);
      if (at >= 0) rows.splice(at, 1);
    },
    list: () => [...rows],
    clear: () => void rows.splice(0),
  };
};

const spec = (tunnel: CloudSqlProxyTunnel, env: Record<string, string> = {}) =>
  cloudSqlProxySpec(tunnel, {
    launch: { tool: 'cloudSqlProxy', program: PROXY, prefixArgs: [], configured: false },
    connectionId: 'c1',
    env: {
      PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
      HOME: temp,
      FAKE_CLOUD_UPSTREAM: String(echoPort),
      FAKE_CLOUD_LOG: path.join(temp, 'log.jsonl'),
      ...env,
    },
    home: temp,
  });

async function open(tunnel: CloudSqlProxyTunnel, env: Record<string, string> = {}): Promise<CloudTunnel> {
  const started = await startCloudTunnel(spec(tunnel, env), {
    tracked: tracked(),
    logger: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
    socket: () => new net.Socket(),
    waitMs: 10_000,
    onEvent: () => undefined,
    signal: new AbortController().signal,
    readyTimeoutMs: 15_000,
    random: () => 0,
  });
  tunnels.push(started);
  return started;
}

const echoed = (port: number, text: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(text));
    sockets.push(socket);
    socket.once('data', (data: Buffer) => resolve(data.toString()));
    socket.once('error', reject);
  });

describe('the Cloud SQL Auth Proxy tunnel', () => {
  it('is the tunnel a Cloud SQL sign-in names, never one a connection sets beside it', () => {
    const auth = { kind: 'gcpCloudSqlIam', instance: TUNNEL.instance, ipType: 'psc' } as const;
    expect(cloudSqlTunnelOf(auth)).toEqual({ ...TUNNEL, ipType: 'psc' });
    expect(cloudTunnelOf({ tunnel: null, auth })).toEqual({ ...TUNNEL, ipType: 'psc' });
    expect(
      cloudSqlTunnelOf({ kind: 'awsRdsIam', accessKeyId: null, profile: null, region: null }),
    ).toBeNull();
    expect(cloudSqlHosts().map((rule) => rule.host)).toEqual([
      'sqladmin.googleapis.com',
      'oauth2.googleapis.com',
    ]);
  });

  it('asks the proxy for a free loopback port with IAM sign-in and the IP type, the instance its one argument', () => {
    const built = spec(TUNNEL);
    expect(built.provider).toBe('cloudSqlProxy');
    expect(built.argsFor(5555)).toEqual([
      '--address=127.0.0.1',
      '--port=5555',
      '--auto-iam-authn',
      '--private-ip',
      'shop-prod:europe-west4:shop-db',
    ]);
    expect(spec({ ...TUNNEL, ipType: 'psc' }).argsFor(1)).toContain('--psc');
    expect(spec({ ...TUNNEL, ipType: 'public' }).argsFor(1)).toHaveLength(4);
    expect(built.secrets).toEqual([]);
    // Ready only for the port this start asked for.
    expect(
      built.ready('2026/11/14 12:00:00 [shop-prod:europe-west4:shop-db] Listening on 127.0.0.1:5555'),
    ).toBe(5555);
    expect(built.ready('2026/11/14 12:00:00 [x] Listening on 127.0.0.1:6666')).toBeNull();
  });

  it.runIf(posix)('starts the proxy and pipes the connection through it', async () => {
    const tunnel = await open(TUNNEL);
    expect(tunnel.localHost).toBe('127.0.0.1');
    expect(await echoed(tunnel.localPort, 'select 1')).toBe('select 1');
    const [run] = readFileSync(path.join(temp, 'log.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { tool: string; argv: string[] });
    expect(run?.tool).toBe('cloudSqlProxy');
    expect(run?.argv.at(-1)).toBe('shop-prod:europe-west4:shop-db');
  });

  it.runIf(posix)('says what to do when the proxy can’t sign in or find the instance', async () => {
    for (const [reason, hint] of [
      ['noCredentials', /gcloud auth application-default login/],
      ['denied', /Cloud SQL Client and Cloud SQL Instance User/],
      ['targetNotFound', /project:region:instance/],
      ['targetUnreachable', /no IP of that type/],
    ] as const) {
      const failed = await open(TUNNEL, { FAKE_CLOUD_FAIL: reason }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed, reason).toMatchObject({ code: 'TOOL_FAILED', data: { tool: 'cloudSqlProxy', reason } });
      expect((failed as { hint?: string }).hint, reason).toMatch(hint);
    }
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { TrackedProcess, TrackedProcesses } from '#core/jobs/tracked';
import { kubeTunnelSpec, type KubeTunnelConfig } from '#core/tunnels/kubernetes';
import { startCloudTunnel, type CloudTunnel, type CloudTunnelEvent } from '#core/tunnels/supervisor';

// WP 5.19 §3.3: a Kubernetes port-forward through the kubectl fake, to a local echo server (FAKE_CLOUD_UPSTREAM).

const posix = process.platform !== 'win32';
const KUBECTL = path.join(import.meta.dirname, 'fixtures', 'bin', 'kubectl');
const CONFIG: KubeTunnelConfig = {
  kind: 'kubernetes',
  kubeconfig: null,
  context: 'staging',
  namespace: 'data',
  resource: { kind: 'service', name: 'postgres' },
  remotePort: 5432,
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
  temp = mkdtempSync(path.join(tmpdir(), 'suite-kube-tunnel-'));
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const tunnel of tunnels.splice(0)) await tunnel.close();
  await new Promise<void>((resolve) => echo.close(() => resolve()));
  rmSync(temp, { recursive: true, force: true });
});

function memoryTracked(): TrackedProcesses {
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
}

const ctx = (env: Record<string, string> = {}, prefixArgs: string[] = []) => ({
  launch: { tool: 'kubectl' as const, program: KUBECTL, prefixArgs, configured: false },
  kubeconfig: null,
  connectionId: 'c1',
  env: {
    PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOME: temp,
    FAKE_CLOUD_UPSTREAM: String(echoPort),
    ...env,
  },
  home: temp,
});

async function open(
  config: KubeTunnelConfig,
  context: ReturnType<typeof ctx>,
  spawned: number[] = [],
): Promise<{ tunnel: CloudTunnel; events: CloudTunnelEvent[] }> {
  const events: CloudTunnelEvent[] = [];
  const tunnel = await startCloudTunnel(kubeTunnelSpec(config, context), {
    tracked: memoryTracked(),
    logger: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
    socket: () => new net.Socket(),
    waitMs: 10_000,
    onEvent: (event) => void events.push(event),
    signal: new AbortController().signal,
    readyTimeoutMs: 15_000,
    random: () => 0,
    spawn: ((...args: Parameters<typeof import('#core/jobs/process-tree').spawnInGroup>) => {
      const child = spawnInGroupReal(...args);
      if (child.pid) spawned.push(child.pid);
      return child;
    }),
  });
  tunnels.push(tunnel);
  return { tunnel, events };
}

const { spawnInGroup: spawnInGroupReal } = await import('#core/jobs/process-tree');

const dial = (port: number): Promise<net.Socket> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => resolve(socket));
    socket.once('error', reject);
    sockets.push(socket);
  });
const echoed = (socket: net.Socket, text: string): Promise<string> =>
  new Promise((resolve, reject) => {
    socket.once('data', (data: Buffer) => resolve(data.toString()));
    socket.once('close', () => reject(new Error('closed before an answer')));
    socket.write(text);
  });
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (check: () => boolean, ms = 5_000): Promise<void> => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

describe('kubeTunnelSpec', () => {
  it("builds §3.3's argv, every value one --name=value argument, and :<remotePort> so kubectl picks the inner port", () => {
    const spec = kubeTunnelSpec(
      { ...CONFIG, kubeconfig: '/home/me/.kube/other' },
      {
        ...ctx(),
        kubeconfig: '/home/me/.kube/other',
      },
    );
    expect(spec.argsFor(null)).toEqual([
      'port-forward',
      '--kubeconfig=/home/me/.kube/other',
      '--context=staging',
      '--namespace=data',
      '--address=127.0.0.1',
      '--pod-running-timeout=30s',
      'service/postgres',
      ':5432',
    ]);
    expect(kubeTunnelSpec({ ...CONFIG, context: null }, ctx()).argsFor(null)).not.toContainEqual(
      expect.stringMatching(/^--context/),
    );
    expect(spec.ready('Forwarding from 127.0.0.1:41234 -> 5432')).toBe(41234);
    expect(spec.ready('Forwarding from [::1]:41234 -> 5432')).toBeNull();
    expect(spec.dropped?.('E1102 portforward.go:413] lost connection to pod')).toBe(true);
  });
});

describe.skipIf(!posix)('a Kubernetes tunnel through the kubectl fake', () => {
  it('forwards bytes through the inner port kubectl reports', async () => {
    const { tunnel } = await open(CONFIG, ctx());
    expect(await echoed(await dial(tunnel.localPort), 'ping')).toBe('ping');
  });

  it('restarts on the next socket after "lost connection to pod", and keeps localPort', async () => {
    const { tunnel, events } = await open(CONFIG, ctx({ FAKE_CLOUD_LOST_AFTER: '1' }));
    const port = tunnel.localPort;
    const first = await dial(port);
    expect(await echoed(first, 'one')).toBe('one');
    first.destroy();
    await until(() => tunnel.state() === 'reconnecting');
    expect(await echoed(await dial(port), 'two')).toBe('two');
    expect(tunnel.localPort).toBe(port);
    expect(events.map((e) => e.type)).toEqual(['reconnecting', 'reconnected']);
  });

  it('kills a kubectl that ignores SIGTERM on close', async () => {
    const spawned: number[] = [];
    const { tunnel } = await open(CONFIG, ctx({}, ['--ignore-sigterm']), spawned);
    await tunnel.close();
    await until(() => spawned.every((pid) => !alive(pid)), 3_000);
  });
});

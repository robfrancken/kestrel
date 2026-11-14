import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { killPidTree, spawnInGroup } from '#core/jobs/process-tree';
import type { TrackedProcess, TrackedProcesses } from '#core/jobs/tracked';
import type { Logger } from '#core/services';
import { createCloudTunnels } from '#core/tunnels/cloud-tunnels';
import {
  startCloudTunnel,
  type CloudTunnel,
  type CloudTunnelEvent,
  type TunnelSpec,
} from '#core/tunnels/supervisor';

// WP 5.19 §3.4: the supervisor runs a forwarding child behind the core's own loopback listener. The child here is a
// small Node script that behaves like `kubectl port-forward`: it listens on the inner port it's given (0 picks one),
// prints kubectl's ready line, and forwards each socket to a local echo server. Knobs come in its environment.

const posix = process.platform !== 'win32';

const FORWARDER = `(() => {
const net = require('net');
const fs = require('fs');
const env = process.env;
if (env.FAKE_IGNORE_SIGTERM) process.on('SIGTERM', () => {});
if (env.FAKE_SECRET) console.log('signing in with ' + env.FAKE_SECRET);
if (env.FAKE_FAIL) { console.error(env.FAKE_FAIL); process.exit(1); }
if (env.FAKE_BUSY_ONCE && !fs.existsSync(env.FAKE_BUSY_ONCE)) {
  fs.writeFileSync(env.FAKE_BUSY_ONCE, '');
  console.error('Unable to listen on port 1: bind: address already in use');
  process.exit(1);
}
if (env.FAKE_NO_READY) { setInterval(() => {}, 1000); return; }
let count = 0;
const exitAfter = Number(env.FAKE_EXIT_AFTER || 0);
const server = net.createServer((socket) => {
  count += 1;
  const upstream = net.connect(Number(env.FAKE_UPSTREAM), '127.0.0.1');
  socket.on('error', () => {});
  upstream.on('error', () => {});
  socket.pipe(upstream).pipe(socket);
  if (exitAfter && count >= exitAfter) socket.on('close', () => process.exit(0));
});
server.listen(Number(process.argv[1] || 0), '127.0.0.1', () => {
  console.log('Forwarding from 127.0.0.1:' + server.address().port + ' -> 5432');
  if (env.FAKE_EXIT_AFTER_READY_MS) setTimeout(() => process.exit(0), Number(env.FAKE_EXIT_AFTER_READY_MS));
});
})();
`;

const READY = /^Forwarding from 127\.0\.0\.1:(\d+) -> \d+$/;

let echo: net.Server;
let echoPort = 0;
let tempDir = '';
const tunnels: CloudTunnel[] = [];
const sockets: net.Socket[] = [];

beforeEach(async () => {
  echo = net.createServer((socket) => {
    socket.on('error', () => undefined);
    socket.pipe(socket);
  });
  await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
  echoPort = (echo.address() as net.AddressInfo).port;
  tempDir = mkdtempSync(path.join(tmpdir(), 'suite-supervisor-'));
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const tunnel of tunnels.splice(0)) await tunnel.close();
  await new Promise<void>((resolve) => echo.close(() => resolve()));
  rmSync(tempDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });

function memoryTracked(): TrackedProcesses & { rows: TrackedProcess[] } {
  const rows: TrackedProcess[] = [];
  return {
    rows,
    add: (row) => void rows.push(row),
    remove: (owner, pid) => {
      const at = rows.findIndex((row) => row.owner === owner && row.pid === pid);
      if (at >= 0) rows.splice(at, 1);
    },
    list: () => [...rows],
    clear: () => void rows.splice(0),
  };
}

function recordingLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  const at = (message: string, fields?: Record<string, unknown>) =>
    void lines.push(`${message} ${JSON.stringify(fields ?? {})}`);
  return { lines, error: at, warn: at, info: at, debug: at };
}

/** A spec whose environment can change between starts (`env` is read at each spawn). */
function forwarder(env: Record<string, string> = {}, overrides: Partial<TunnelSpec> = {}) {
  const live: Record<string, string> = {
    PATH: process.env['PATH'] ?? '',
    FAKE_UPSTREAM: String(echoPort),
    ...env,
  };
  const ports: number[] = [];
  const spec: TunnelSpec = {
    connectionId: 'c1',
    provider: 'kubernetes',
    launch: { tool: 'kubectl', program: process.execPath, prefixArgs: ['-e', FORWARDER], configured: false },
    innerPort: async () => {
      const port = await freePort();
      ports.push(port);
      return port;
    },
    argsFor: (port) => [String(port ?? 0)],
    get env() {
      return { ...live };
    },
    cwd: undefined,
    secrets: ['s3cret-key-value'],
    ready: (line) => {
      const match = READY.exec(line);
      return match ? Number(match[1]) : null;
    },
    innerHost: () => Promise.resolve('127.0.0.1'),
    label: 'the fake forwarder',
    ...overrides,
  };
  return { spec, live, ports };
}

function depsFor(overrides: Partial<Parameters<typeof startCloudTunnel>[1]> = {}) {
  const events: CloudTunnelEvent[] = [];
  const tracked = memoryTracked();
  const logger = recordingLogger();
  const spawned: number[] = [];
  const killed: number[] = [];
  const deps = {
    tracked,
    logger,
    socket: () => new net.Socket(),
    waitMs: 5_000,
    onEvent: (event: CloudTunnelEvent) => void events.push(event),
    signal: new AbortController().signal,
    readyTimeoutMs: 10_000,
    random: () => 0,
    spawn: ((...args: Parameters<typeof spawnInGroup>) => {
      const child = spawnInGroup(...args);
      if (child.pid) spawned.push(child.pid);
      return child;
    }) as typeof spawnInGroup,
    kill: (pid: number) => {
      killed.push(pid);
      killPidTree(pid);
    },
    ...overrides,
  };
  return { deps, events, tracked, logger, spawned, killed };
}

async function start(spec: TunnelSpec, deps: Parameters<typeof startCloudTunnel>[1]): Promise<CloudTunnel> {
  const tunnel = await startCloudTunnel(spec, deps);
  tunnels.push(tunnel);
  return tunnel;
}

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
const closed = (socket: net.Socket): Promise<void> =>
  new Promise((resolve) => (socket.destroyed ? resolve() : socket.once('close', () => resolve())));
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

describe.skipIf(!posix)('startCloudTunnel', () => {
  it('is ready on the parsed line, pipes sockets from the core listener on 127.0.0.1, and tracks the child', async () => {
    const { spec } = forwarder();
    const { deps, tracked } = depsFor();
    const tunnel = await start(spec, deps);
    expect(tunnel.localHost).toBe('127.0.0.1');
    expect(tunnel.state()).toBe('ready');
    expect(await echoed(await dial(tunnel.localPort), 'ping')).toBe('ping');
    await until(() => tracked.rows.length === 1);
    expect(tracked.rows[0]).toMatchObject({ kind: 'cloudTunnel', owner: 'cloudTunnel:c1' });
  });

  it('records the identity read after the spawn: a script shows its interpreter', async () => {
    const { spec } = forwarder();
    const { deps, tracked } = depsFor();
    await start(spec, deps);
    await until(() => tracked.rows.length === 1);
    expect(path.basename(tracked.rows[0]?.program ?? '')).toMatch(/node/i);
  });

  it('fails with TIMEOUT after readyTimeoutMs, and kills the tree', async () => {
    const { spec } = forwarder({ FAKE_NO_READY: '1' });
    const { deps, spawned, tracked } = depsFor({ readyTimeoutMs: 300 });
    await expect(startCloudTunnel(spec, deps)).rejects.toMatchObject({
      code: 'TIMEOUT',
      data: { reason: 'timeout', phase: 'tunnel', tool: 'kubectl' },
    });
    await until(() => spawned.every((pid) => !alive(pid)));
    await until(() => tracked.rows.length === 0);
  });

  it('classifies an exit before ready', async () => {
    const { spec } = forwarder({ FAKE_FAIL: 'Error from server (Forbidden): pods "pg" is forbidden' });
    await expect(startCloudTunnel(spec, depsFor().deps)).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      data: { reason: 'denied', tool: 'kubectl' },
    });
  });

  it('fails the start when the binary was removed after detection, and the core keeps running', async () => {
    const { spec } = forwarder();
    const gone = {
      ...spec,
      launch: { ...spec.launch, program: path.join(tempDir, 'kubectl'), prefixArgs: [] },
    };
    await expect(startCloudTunnel(gone, depsFor().deps)).rejects.toMatchObject({ code: 'TOOL_NOT_FOUND' });
  });

  it('logs every line redacted', async () => {
    const { spec } = forwarder({ FAKE_SECRET: 's3cret-key-value' });
    const { deps, logger } = depsFor();
    await start(spec, deps);
    await until(() => logger.lines.some((line) => line.includes('signing in with')));
    expect(logger.lines.join('\n')).not.toContain('s3cret-key-value');
  });

  // Review of #537: the user can now turn on debug, the level that logs the tool's output, so a credential the core
  // never typed (a token the tool or its sign-in plugin prints) is redacted by its shape.
  it('logs the tool\'s output redacted by shape too, for secrets the core never typed', async () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJlLXBhcnQ';
    const { spec } = forwarder({ FAKE_SECRET: `Authorization: Bearer AbC123xyz789tokenvalue ${token}` });
    const { deps, logger } = depsFor();
    await start(spec, deps);
    await until(() => logger.lines.some((line) => line.includes('signing in with')));
    const logged = logger.lines.join('\n');
    expect(logged).not.toContain('AbC123xyz789tokenvalue');
    expect(logged).not.toContain(token);
  });

  it('retries on a new inner port when the tool reports the port in use', async () => {
    const { spec, ports } = forwarder({ FAKE_BUSY_ONCE: path.join(tempDir, 'busy') });
    const tunnel = await start(spec, depsFor().deps);
    expect(ports).toHaveLength(2);
    expect(existsSync(path.join(tempDir, 'busy'))).toBe(true);
    expect(await echoed(await dial(tunnel.localPort), 'a')).toBe('a');
  });

  it('starts nothing after a drop until the next socket, which waits, then is piped to the new child', async () => {
    const { spec } = forwarder({ FAKE_EXIT_AFTER: '1' });
    const { deps, events, spawned } = depsFor();
    const tunnel = await start(spec, deps);
    const port = tunnel.localPort;
    const first = await dial(port);
    expect(await echoed(first, 'one')).toBe('one');
    first.destroy();
    await until(() => tunnel.state() === 'reconnecting');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(spawned).toHaveLength(1);
    const second = await dial(port);
    expect(await echoed(second, 'two')).toBe('two');
    expect(tunnel.localPort).toBe(port);
    expect(events.map((e) => e.type)).toEqual(['reconnecting', 'reconnected']);
    expect(spawned).toHaveLength(2);
  });

  it('never pipes to a process that took the old inner port', async () => {
    const { spec, ports } = forwarder({ FAKE_EXIT_AFTER: '1' });
    const tunnel = await start(spec, depsFor().deps);
    const first = await dial(tunnel.localPort);
    await echoed(first, 'one');
    first.destroy();
    await until(() => tunnel.state() === 'reconnecting');
    const squatted: net.Socket[] = [];
    const squatter = net.createServer((socket) => squatted.push(socket));
    await new Promise<void>((resolve) => squatter.listen(ports[0], '127.0.0.1', resolve));
    try {
      expect(await echoed(await dial(tunnel.localPort), 'two')).toBe('two');
      expect(squatted).toHaveLength(0);
    } finally {
      for (const socket of squatted) socket.destroy();
      await new Promise<void>((resolve) => squatter.close(() => resolve()));
    }
  });

  it('resets a socket that waits past waitMs', async () => {
    const { spec, live } = forwarder({ FAKE_EXIT_AFTER: '1' });
    const tunnel = await start(spec, depsFor({ waitMs: 300 }).deps);
    const first = await dial(tunnel.localPort);
    await echoed(first, 'one');
    first.destroy();
    await until(() => tunnel.state() === 'reconnecting');
    live['FAKE_NO_READY'] = '1';
    const waiting = await dial(tunnel.localPort);
    const started = Date.now();
    await closed(waiting);
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('closes without retrying when a restart is denied', async () => {
    const { spec, live } = forwarder({ FAKE_EXIT_AFTER: '1' });
    const { deps, events, spawned } = depsFor();
    const tunnel = await start(spec, deps);
    const first = await dial(tunnel.localPort);
    await echoed(first, 'one');
    first.destroy();
    await until(() => tunnel.state() === 'reconnecting');
    live['FAKE_FAIL'] = 'Error from server (Forbidden): pods "pg" is forbidden';
    await closed(await dial(tunnel.localPort));
    await until(() => tunnel.state() === 'closed');
    expect(spawned).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: 'closed', error: { data: { reason: 'denied' } } });
  });

  it('closes during a backoff wait without killing anything twice, and leaves no child', async () => {
    const { spec, live } = forwarder({ FAKE_EXIT_AFTER: '1' });
    const { deps, spawned, killed } = depsFor({ random: () => 0 });
    const tunnel = await start(spec, deps);
    const first = await dial(tunnel.localPort);
    await echoed(first, 'one');
    first.destroy();
    await until(() => tunnel.state() === 'reconnecting');
    live['FAKE_FAIL'] = 'Unable to connect to the server: dial tcp: i/o timeout';
    void dial(tunnel.localPort).catch(() => undefined);
    await until(() => spawned.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await tunnel.close();
    expect(tunnel.state()).toBe('closed');
    expect(new Set(killed).size).toBe(killed.length);
    await until(() => spawned.every((pid) => !alive(pid)));
  });
});

describe.skipIf(!posix)('review of #490', () => {
  /** A spawn that adds `extra(n)` to the n-th child's environment. */
  const counting = (spawned: number[], extra: (n: number) => NodeJS.ProcessEnv) =>
    ((command: string, args: readonly string[], options: Parameters<typeof spawnInGroup>[2] = {}) => {
      const child = spawnInGroup(command, args, {
        ...options,
        env: { ...options.env, ...extra(spawned.length + 1) },
      });
      if (child.pid) spawned.push(child.pid);
      return child;
    }) as typeof spawnInGroup;

  it('M1: a child that exits after its ready line, before innerHost answers, is restarted, never handed back', async () => {
    const spawned: number[] = [];
    const { spec } = forwarder(
      { FAKE_EXIT_AFTER: '1' },
      {
        innerHost: async () => {
          if (spawned.length === 2) await new Promise((resolve) => setTimeout(resolve, 300));
          return '127.0.0.1';
        },
      },
    );
    const { deps } = depsFor({
      spawn: counting(spawned, (n) => (n === 2 ? { FAKE_EXIT_AFTER_READY_MS: '10' } : {})),
    });
    const tunnel = await start(spec, deps);
    const first = await dial(tunnel.localPort);
    await echoed(first, 'one');
    first.destroy();
    await until(() => tunnel.state() === 'reconnecting');
    expect(await echoed(await dial(tunnel.localPort), 'two')).toBe('two');
    expect(spawned).toHaveLength(3);
    expect(alive(spawned[1] ?? 0)).toBe(false);
  });

  it('M2: close during a spawning restart kills the child', async () => {
    const spawned: number[] = [];
    const { spec } = forwarder({ FAKE_EXIT_AFTER: '1' });
    const { deps } = depsFor({ spawn: counting(spawned, (n) => (n === 2 ? { FAKE_NO_READY: '1' } : {})) });
    const tunnel = await start(spec, deps);
    const first = await dial(tunnel.localPort);
    await echoed(first, 'one');
    first.destroy();
    await until(() => tunnel.state() === 'reconnecting');
    void dial(tunnel.localPort).catch(() => undefined);
    await until(() => spawned.length === 2);
    await tunnel.close();
    await until(() => !alive(spawned[1] ?? 0), 3_000);
  });

  it('M2: an abort during the first start kills the spawning child, and the start rejects', async () => {
    const spawned: number[] = [];
    const controller = new AbortController();
    const { spec } = forwarder({ FAKE_NO_READY: '1' });
    const { deps } = depsFor({ spawn: counting(spawned, () => ({})), signal: controller.signal });
    const starting = startCloudTunnel(spec, deps);
    await until(() => spawned.length === 1);
    controller.abort();
    await expect(starting).rejects.toMatchObject({ code: 'CANCELLED' });
    await until(() => !alive(spawned[0] ?? 0), 3_000);
  });

  it('M2: killAll reaches a tunnel whose first child is still starting', async () => {
    const spawned: number[] = [];
    const registry = createCloudTunnels({} as never);
    const { spec } = forwarder({ FAKE_NO_READY: '1' });
    const { deps } = depsFor({ spawn: counting(spawned, () => ({})), readyTimeoutMs: 5_000 });
    const starting = registry.start(spec, deps).catch((error: unknown) => error);
    await until(() => spawned.length === 1);
    registry.killAll();
    await until(() => !alive(spawned[0] ?? 0), 3_000);
    await expect(starting).resolves.toMatchObject({ code: expect.any(String) as string });
  });

  it('L1: stops retrying once no socket waits, and stays reconnecting', async () => {
    const spawned: number[] = [];
    const { spec } = forwarder({ FAKE_EXIT_AFTER: '1' });
    const { deps, events } = depsFor({
      waitMs: 200,
      spawn: counting(spawned, (n) =>
        n >= 2 ? { FAKE_FAIL: 'Unable to connect to the server: dial tcp: i/o timeout' } : {},
      ),
    });
    const tunnel = await start(spec, deps);
    const first = await dial(tunnel.localPort);
    await echoed(first, 'one');
    first.destroy();
    await until(() => tunnel.state() === 'reconnecting');
    await closed(await dial(tunnel.localPort));
    // The socket gave up after 200 ms; the backoff (1 s) then finds nobody waiting.
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(spawned).toHaveLength(2);
    expect(tunnel.state()).toBe('reconnecting');
    expect(events.map((e) => e.type)).toEqual(['reconnecting']);
  });
});

describe.skipIf(!posix)('startCloudTunnel with the kubectl fake', () => {
  const KUBECTL = path.join(import.meta.dirname, 'fixtures', 'bin', 'kubectl');
  const kubectl = (env: Record<string, string>): TunnelSpec => ({
    ...forwarder().spec,
    launch: { tool: 'kubectl', program: KUBECTL, prefixArgs: [], configured: false },
    innerPort: () => Promise.resolve(null),
    argsFor: () => ['port-forward', '--namespace=data', '--address=127.0.0.1', 'service/postgres', ':5432'],
    env: { PATH: process.env['PATH'] ?? '', FAKE_CLOUD_UPSTREAM: String(echoPort), ...env },
    dropped: (line) => /lost connection to pod/.test(line),
  });

  it('forwards through the fake, and restarts after a lost connection on the next socket', async () => {
    const { deps, events, spawned } = depsFor();
    const tunnel = await start(kubectl({ FAKE_CLOUD_LOST_AFTER: '1' }), deps);
    const first = await dial(tunnel.localPort);
    expect(await echoed(first, 'one')).toBe('one');
    first.destroy();
    await until(() => tunnel.state() === 'reconnecting');
    expect(await echoed(await dial(tunnel.localPort), 'two')).toBe('two');
    expect(events.map((e) => e.type)).toEqual(['reconnecting', 'reconnected']);
    expect(spawned).toHaveLength(2);
  });
});

describe.skipIf(!posix)('createCloudTunnels', () => {
  it('signals every live child synchronously on killAll, even one that ignores SIGTERM', async () => {
    const registry = createCloudTunnels({} as never);
    const { spec } = forwarder({ FAKE_IGNORE_SIGTERM: '1' });
    const { deps, spawned } = depsFor({ kill: (pid) => killPidTree(pid) });
    const tunnel = await registry.start(spec, deps);
    tunnels.push(tunnel);
    expect(spawned).toHaveLength(1);
    registry.killAll();
    await until(() => !alive(spawned[0] ?? 0), 3_000);
  });
});

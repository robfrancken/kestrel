import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { TrackedProcess, TrackedProcesses } from '#core/jobs/tracked';
import {
  freeLoopbackPort,
  ssmHosts,
  ssmPluginWarning,
  ssmTunnelSpec,
  type SsmContext,
  type SsmTunnelConfig,
} from '#core/tunnels/aws-ssm';
import { startCloudTunnel, type CloudTunnel, type CloudTunnelEvent } from '#core/tunnels/supervisor';

// WP 5.19 §3.2: an SSM port forward through the fake AWS CLI, which runs the fake Session Manager plugin by name from
// its own PATH, as the real one does. The plugin forwards to a local echo server (FAKE_CLOUD_UPSTREAM).

const posix = process.platform !== 'win32';
const BIN = path.join(import.meta.dirname, 'fixtures', 'bin');
const SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';

const CONFIG: SsmTunnelConfig = {
  kind: 'awsSsm',
  target: 'i-0123456789abcdef0',
  remoteHost: 'db.internal',
  remotePort: 5432,
  accessKeyId: null,
  profile: 'dev',
  region: 'eu-west-1',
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
  temp = mkdtempSync(path.join(tmpdir(), 'suite-ssm-'));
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

/** A decoy plugin, later on PATH than the resolved one: it records that it ran. */
function decoyFolder(): { dir: string; ran: string } {
  const dir = path.join(temp, 'decoy');
  const ran = path.join(temp, 'decoy-ran');
  const file = path.join(dir, 'session-manager-plugin');
  mkdirSync(dir);
  writeFileSync(file, `#!/bin/sh\ntouch '${ran}'\nexit 1\n`);
  chmodSync(file, 0o755);
  return { dir, ran };
}

function contextFor(extra: Record<string, string> = {}, secret: string | null = null): SsmContext {
  return {
    launch: {
      aws: { tool: 'aws', program: path.join(BIN, 'aws'), prefixArgs: [], configured: false },
      plugin: {
        tool: 'sessionManagerPlugin',
        program: path.join(BIN, 'session-manager-plugin'),
        prefixArgs: [],
        configured: false,
      },
    },
    secret,
    region: 'eu-west-1',
    connectionId: 'c1',
    socket: () => new net.Socket(),
    env: {
      PATH: [path.dirname(process.execPath), '/usr/bin', '/bin', extra['DECOY'] ?? '']
        .filter(Boolean)
        .join(':'),
      HOME: temp,
      FAKE_CLOUD_UPSTREAM: String(echoPort),
      ...extra,
    },
    home: temp,
  };
}

async function open(
  config: SsmTunnelConfig,
  ctx: SsmContext,
): Promise<{ tunnel: CloudTunnel; events: CloudTunnelEvent[] }> {
  const events: CloudTunnelEvent[] = [];
  const tunnel = await startCloudTunnel(ssmTunnelSpec(config, ctx), {
    tracked: memoryTracked(),
    logger: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
    socket: () => new net.Socket(),
    waitMs: 10_000,
    onEvent: (event) => void events.push(event),
    signal: new AbortController().signal,
    readyTimeoutMs: 15_000,
    random: () => 0,
  });
  tunnels.push(tunnel);
  return { tunnel, events };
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
const runs = (log: string): { argv: string[]; env: Record<string, string> }[] =>
  readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { tool: string; argv: string[]; env: Record<string, string> })
    .filter((run) => (run as unknown as { tool: string }).tool === 'aws');

describe('ssmTunnelSpec', () => {
  it('passes every user value as one --name=value argument, with the parameters as JSON', () => {
    const spec = ssmTunnelSpec(CONFIG, contextFor());
    const args = spec.argsFor(40123);
    expect(args).toEqual([
      'ssm',
      'start-session',
      '--target=i-0123456789abcdef0',
      '--document-name=AWS-StartPortForwardingSessionToRemoteHost',
      expect.stringMatching(/^--parameters=/) as string,
      '--profile=dev',
      '--region=eu-west-1',
    ]);
    expect(JSON.parse((args[4] ?? '').slice('--parameters='.length))).toEqual({
      host: ['db.internal'],
      portNumber: ['5432'],
      localPortNumber: ['40123'],
    });
    for (const arg of args.slice(2)) expect(arg, arg).toMatch(/^--[a-z-]+=/);
  });

  it('with typed keys passes no --profile, and the secret only in the environment', () => {
    const spec = ssmTunnelSpec({ ...CONFIG, accessKeyId: 'AKIAIOSFODNN7EXAMPLE' }, contextFor({}, SECRET));
    const args = spec.argsFor(40123);
    expect(args.some((arg) => arg.startsWith('--profile'))).toBe(false);
    expect(args.join(' ')).not.toContain(SECRET);
    expect(spec.env['AWS_SECRET_ACCESS_KEY']).toBe(SECRET);
    expect(spec.env['AWS_ACCESS_KEY_ID']).toBe('AKIAIOSFODNN7EXAMPLE');
    expect(spec.env['AWS_PROFILE']).toBeUndefined();
    expect(spec.secrets).toEqual([SECRET]);
  });

  it('is ready on the plugin line, with the port it names', () => {
    const spec = ssmTunnelSpec(CONFIG, contextFor());
    spec.argsFor(40123);
    expect(spec.ready('Port 40123 opened for sessionId dev-0abc123.')).toBe(40123);
    expect(spec.ready('Starting session with SessionId: dev-0abc123')).toBeNull();
  });

  // Review of #494, M1: only the inner port the core asked for, never another the line names.
  it('is ready only for the inner port it was given, and never past 65535', () => {
    const spec = ssmTunnelSpec(CONFIG, contextFor());
    expect(spec.ready('Port 40123 opened for sessionId dev-0abc123.')).toBeNull();
    spec.argsFor(40123);
    expect(spec.ready('Port 40124 opened for sessionId dev-0abc123.')).toBeNull();
    expect(spec.ready('Port 99999 opened for sessionId dev-0abc123.')).toBeNull();
    expect(spec.ready('Port 040123 opened for sessionId dev-0abc123.')).toBeNull();
    // Each start gets a new inner port: the next line must name that one.
    spec.argsFor(40200);
    expect(spec.ready('Port 40123 opened for sessionId dev-0abc123.')).toBeNull();
    expect(spec.ready('Port 40200 opened for sessionId dev-0abc456.')).toBe(40200);
  });

  // Review of #494, M2: a typed access key without its secret never falls back to the default identity.
  it('refuses a typed access key whose secret is missing', () => {
    expect(() =>
      ssmTunnelSpec({ ...CONFIG, accessKeyId: 'AKIAIOSFODNN7EXAMPLE' }, contextFor({}, null)),
    ).toThrow(expect.objectContaining({ code: 'SECRET_UNAVAILABLE' }));
  });

  it("probes the plugin's localhost listener on 127.0.0.1, then ::1", async () => {
    const spec = ssmTunnelSpec(CONFIG, contextFor());
    const v4 = net.createServer();
    await new Promise<void>((resolve) => v4.listen(0, '127.0.0.1', resolve));
    expect(await spec.innerHost((v4.address() as net.AddressInfo).port)).toBe('127.0.0.1');
    await new Promise<void>((resolve) => v4.close(() => resolve()));
    const v6 = net.createServer();
    const listening = await new Promise<boolean>((resolve) => {
      v6.once('error', () => resolve(false));
      v6.listen(0, '::1', () => resolve(true));
    });
    if (listening) {
      expect(await spec.innerHost((v6.address() as net.AddressInfo).port)).toBe('::1');
      await new Promise<void>((resolve) => v6.close(() => resolve()));
    }
  });

  it('picks a free loopback port for each start', async () => {
    const [a, b] = [await freeLoopbackPort(), await freeLoopbackPort()];
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
  });
});

describe.skipIf(!posix)('an SSM tunnel through the fake AWS CLI', () => {
  it('forwards bytes, runs the resolved plugin and never the decoy, with the argv the spec built', async () => {
    const { dir, ran } = decoyFolder();
    const log = path.join(temp, 'runs.jsonl');
    const { tunnel } = await open(CONFIG, contextFor({ DECOY: dir, FAKE_CLOUD_LOG: log }));
    expect(await echoed(await dial(tunnel.localPort), 'ping')).toBe('ping');
    expect(existsSync(ran)).toBe(false);
    const [run] = runs(log);
    expect(run?.argv.slice(0, 3)).toEqual(['ssm', 'start-session', '--target=i-0123456789abcdef0']);
  });

  it('starts a new plugin on the next socket after it exits, and keeps localPort', async () => {
    // The supervisor's probe of the inner port is the plugin's first connection; the client's is its second.
    const { tunnel, events } = await open(CONFIG, contextFor({ FAKE_CLOUD_EXIT_AFTER: '2' }));
    const port = tunnel.localPort;
    const first = await dial(port);
    expect(await echoed(first, 'one')).toBe('one');
    first.destroy();
    const until = Date.now() + 5_000;
    while (tunnel.state() !== 'reconnecting' && Date.now() < until)
      await new Promise((r) => setTimeout(r, 20));
    expect(await echoed(await dial(port), 'two')).toBe('two');
    expect(tunnel.localPort).toBe(port);
    expect(events.map((e) => e.type)).toEqual(['reconnecting', 'reconnected']);
  });
});

describe('ssmHosts', () => {
  it('names the SSM endpoints for the region, in China too', () => {
    expect(ssmHosts('eu-west-1')).toEqual([
      { host: 'ssm.eu-west-1.amazonaws.com', port: 443, protocol: 'https' },
      { host: 'ssmmessages.eu-west-1.amazonaws.com', port: 443, protocol: 'https' },
    ]);
    expect(ssmHosts('cn-north-1').map((rule) => rule.host)).toEqual([
      'ssm.cn-north-1.amazonaws.com.cn',
      'ssmmessages.cn-north-1.amazonaws.com.cn',
    ]);
  });
});

describe('ssmPluginWarning (Q13)', () => {
  it('warns about a plugin older than 1.2.536.0, which gets the session token in argv', () => {
    expect(ssmPluginWarning('1.2.497.0')).toMatch(/older than 1\.2\.536\.0/);
    expect(ssmPluginWarning('1.2.536.0')).toBeNull();
    expect(ssmPluginWarning('1.2.650.0')).toBeNull();
    expect(ssmPluginWarning(null)).toBeNull();
  });
});

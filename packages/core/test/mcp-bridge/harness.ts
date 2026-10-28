import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import type net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import {
  MCP_BRIDGE_CLIENT_LINE_MAX,
  MCP_BRIDGE_SERVER_LINE_MAX,
  type ConnectionDraft,
  type EnvironmentTag,
} from '@suite/contracts';
import { bridgeProof, connectLocalSocket } from '@suite/egress';
import {
  createBridgeClient,
  createCoreClient,
  createMemoryPair,
  streamTransport,
  type BridgeClient,
  type CoreClient,
} from '@suite/rpc';
import { afterEach, beforeEach, expect } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import type { McpBridgeOptions } from '#core/mcp-bridge';
import { bridgeFolder } from '#core/mcp-bridge/endpoint';
import { randomSecret, readTokenFile, sameProof } from '#core/mcp-bridge/token';
import { grantProjectFolder } from '../runtime/fakes';

// The MCP bridge's tests (WP 5.18 PR 2): a core with a window client, and agents that connect to the bridge over its
// real socket the way suite-mcp will.

export interface BridgeFixture {
  root: string;
  dataDir: string;
  core: CoreHandle;
  /** A window. */
  app: CoreClient;
  /** The core again with seams, for a test that needs them; the next case starts fresh. */
  restart(options: McpBridgeOptions): void;
}

export function useBridge(options: McpBridgeOptions = {}): BridgeFixture {
  const fixture = {} as BridgeFixture;
  const sockets: net.Socket[] = [];
  const start = (mcp: McpBridgeOptions): void => {
    fixture.core = startCore({
      parentPort: null,
      paths: {
        dataDir: fixture.dataDir,
        tempDir: path.join(fixture.root, 'tmp'),
        logsDir: path.join(fixture.root, 'logs'),
      },
      logger: silentLogger,
      validateResults: true,
      mcp,
    });
    const [a, b] = createMemoryPair();
    fixture.core.connect(b);
    fixture.app = createCoreClient(a, { windowId: 'w1', validateResults: true });
  };
  beforeEach(() => {
    // Short, so the socket's path fits sun_path on macOS.
    fixture.root = realpathSync(
      mkdtempSync(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'mcpb-')),
    );
    fixture.dataDir = path.join(fixture.root, 'data');
    mkdirSync(fixture.dataDir);
    start(options);
  });
  fixture.restart = (mcp) => {
    fixture.core.close();
    start(mcp);
  };
  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.destroy();
    fixture.core.close();
    rmSync(fixture.root, { recursive: true, force: true });
  });
  (fixture as BridgeFixture & { track: (socket: net.Socket) => void }).track = (socket) =>
    sockets.push(socket);
  return fixture;
}

const track = (fixture: BridgeFixture, socket: net.Socket): void =>
  (fixture as BridgeFixture & { track: (socket: net.Socket) => void }).track(socket);

/** The raw socket to the bridge, with every byte each way recorded. */
export async function rawSocket(fixture: BridgeFixture): Promise<{
  socket: net.Socket;
  sent: string[];
  received: string[];
  closed: Promise<void>;
}> {
  const { endpoint } = await readTokenFile(bridgeFolder(fixture.dataDir));
  const socket = await connectLocalSocket(endpoint);
  track(fixture, socket);
  const sent: string[] = [];
  const received: string[] = [];
  const write = socket.write.bind(socket);
  socket.write = (chunk: string | Uint8Array, ...rest: never[]) => {
    sent.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return write(chunk, ...rest);
  };
  socket.on('data', (chunk: Buffer) => received.push(chunk.toString('utf8')));
  // A write the bridge cut off (EPIPE) is the point of some tests, not a failure.
  socket.on('error', () => undefined);
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  return { socket, sent, received, closed };
}

export interface Agent {
  bridge: BridgeClient;
  project: { id: string; name: string } | null;
  tools: string[];
  sent: string[];
  received: string[];
  closed: Promise<void>;
}

/** An agent as suite-mcp will be: hello, check the server's proof, then prove itself with a name and a folder. */
export async function agent(
  fixture: BridgeFixture,
  {
    name = 'claude-code',
    version = '1.0.0',
    root = null,
  }: { name?: string; version?: string | null; root?: string | null } = {},
): Promise<Agent> {
  const { token } = await readTokenFile(bridgeFolder(fixture.dataDir));
  const raw = await rawSocket(fixture);
  const bridge = createBridgeClient(
    streamTransport(raw.socket, {
      maxInboundBytes: MCP_BRIDGE_SERVER_LINE_MAX,
      maxOutboundBytes: MCP_BRIDGE_CLIENT_LINE_MAX,
    }),
    { validateResults: true },
  );
  const nonce = randomSecret();
  const hello = await bridge.bridge.hello({ nonce });
  expect(sameProof(hello.proof, bridgeProof(token, 'server', nonce, hello.nonce))).toBe(true);
  const proved = await bridge.bridge.prove({
    proof: bridgeProof(token, 'client', nonce, hello.nonce),
    client: { name, version },
    root,
  });
  return { bridge, ...proved, sent: raw.sent, received: raw.received, closed: raw.closed };
}

/** One NDJSON line to the raw socket. */
export const line = (message: unknown): string => `${JSON.stringify(message)}\n`;

export const hello = (contractVersion: string) => ({ t: 'hello', role: 'client', contractVersion });

const draft = (name: string, environment: EnvironmentTag): ConnectionDraft => ({
  name,
  engine: 'postgres',
  groupId: null,
  color: null,
  environment,
  safeMode: 'default',
  host: 'db.internal',
  port: 5432,
  socketPath: null,
  database: 'app',
  user: 'admin',
  file: null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
});

/** A saved connection, opted in for agents unless `read` is false. */
export async function connection(
  fixture: BridgeFixture,
  name: string,
  environment: EnvironmentTag = 'development',
  access: { read?: boolean; writes?: boolean } = {},
): Promise<string> {
  const { id } = await fixture.app.connections.save({ draft: draft(name, environment) });
  if (access.read !== false)
    await fixture.app.mcp.access.set({
      connectionId: id,
      read: true,
      writes: access.writes ?? false,
      ...(environment === 'staging' || environment === 'production' ? { confirmName: name } : {}),
    });
  return id;
}

/** A Project at `<root>/<folder>` with the given environments. */
export async function project(
  fixture: BridgeFixture,
  folder: string,
  environments: { key: string; name: string; tag: EnvironmentTag }[] = [
    { key: 'local', name: 'Local', tag: 'local' },
  ],
): Promise<{ id: string; root: string }> {
  const root = path.join(fixture.root, folder);
  mkdirSync(root, { recursive: true });
  grantProjectFolder(fixture.core.services.store, root);
  const { id } = await fixture.app.projects.create({ rootPath: root });
  await fixture.app.projects.update({ projectId: id, patch: { environments } });
  return { id, root };
}

export const link = (
  fixture: BridgeFixture,
  projectId: string,
  environmentKey: string,
  connectionId: string,
) =>
  fixture.app.projects.link({
    projectId,
    environmentKey,
    applet: 'database',
    kind: 'connection',
    targetId: connectionId,
  });

/**
 * A SQLite file with an `mcp_canary` row, then whatever `setup` adds, saved as the connection `shop-local` and opted in
 * for agents to read, and to write when `writes` is on.
 */
export async function sqliteConnection(
  fixture: BridgeFixture,
  {
    setup = () => undefined,
    environment = 'development',
    safeMode = 'off',
    options = {},
    writes = false,
  }: {
    setup?: (db: Database.Database) => void;
    environment?: EnvironmentTag;
    safeMode?: ConnectionDraft['safeMode'];
    options?: Record<string, string>;
    writes?: boolean;
  } = {},
): Promise<{ id: string; file: string }> {
  const file = path.join(fixture.root, `shop-${Math.random().toString(36).slice(2)}.sqlite`);
  const db = new Database(file);
  db.exec(`
    create table mcp_canary (id integer primary key, note text);
    insert into mcp_canary (note) values ('alive');
  `);
  setup(db);
  db.close();
  await savedGrantsOf(fixture.core.services).grant('database', [file]);
  const { id } = await fixture.app.connections.save({
    draft: {
      name: 'shop-local',
      engine: 'sqlite',
      groupId: null,
      color: null,
      environment,
      safeMode,
      host: null,
      port: null,
      socketPath: null,
      database: null,
      user: null,
      file,
      ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
      ssh: null,
      options,
      secretPolicy: {},
    },
  });
  await fixture.app.mcp.access.set({ connectionId: id, read: true, writes });
  return { id, file };
}

/** The canary's notes, read straight from the file. */
export function canary(file: string): unknown[] {
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare('select note from mcp_canary order by id').all();
  } finally {
    db.close();
  }
}

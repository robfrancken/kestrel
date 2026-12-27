import { createHmac, randomBytes } from 'node:crypto';
import { posix, win32 } from 'node:path';

import { brand } from '@suite/brand';
import { MCP_BRIDGE_CLIENT_LINE_MAX, MCP_BRIDGE_SERVER_LINE_MAX, type McpTool } from '@suite/contracts';
import {
  createBridgeServer,
  streamTransport,
  type BridgeHandlers,
  type BridgeServer,
  type ByteStreamLike,
  type OriginPort,
} from '@suite/rpc';

import { memoryFiles, type MemoryEntry } from './memory-files';
import { byteStreamPair } from './streams';

export type FakePlatform = 'darwin' | 'linux' | 'win32';

export const UID = 501;
/** The database tools; READ_TOOLS are those listed while the bridge can't be reached. */
export const DATABASE_TOOLS: McpTool[] = [
  'list_connections',
  'list_schemas',
  'describe_table',
  'run_query',
  'explain_query',
  'run_write',
];
export const READ_TOOLS: McpTool[] = DATABASE_TOOLS.filter((tool) => tool !== 'run_write');
export const FINDINGS_TOOLS: McpTool[] = ['list_findings', 'get_finding'];
export const REQUESTS_TOOLS: McpTool[] = ['list_requests', 'get_request'];
export const DEPLOYS_TOOLS: McpTool[] = ['list_deploys'];
export const MONITOR_TOOLS: McpTool[] = [
  'monitor_list_servers',
  'monitor_list_alerts',
  'monitor_list_error_groups',
  'monitor_search_logs',
];
/** 2.84.0: listed whenever the bridge is on; it saves nothing. */
export const PROPOSE_TOOLS: McpTool[] = ['propose_connection'];
/** Every tool this server has. */
export const ALL_TOOLS: McpTool[] = [
  ...DATABASE_TOOLS,
  ...PROPOSE_TOOLS,
  ...FINDINGS_TOOLS,
  ...REQUESTS_TOOLS,
  ...DEPLOYS_TOOLS,
  ...MONITOR_TOOLS,
];

/**
 * The proof as plan §3.1.2 defines it, written out here rather than imported, so the tests pin the byte layout:
 * HMAC-SHA256 keyed with the token's 32 bytes over the ASCII label, then the client's nonce, then the server's.
 */
export function proofOf(token: string, label: 'server' | 'client', nc: string, ns: string): string {
  return createHmac('sha256', Buffer.from(token, 'base64url'))
    .update(label)
    .update(Buffer.from(nc, 'base64url'))
    .update(Buffer.from(ns, 'base64url'))
    .digest('base64url');
}

export interface FakeBridgeOptions {
  platform?: FakePlatform;
  /** The tools `prove` and `bridge.changed` offer. */
  tools?: McpTool[];
  /** The Project a root lies in, as the core would resolve it. */
  projectFor?: (root: string | null) => { id: string; name: string } | null;
  /** A server that doesn't hold the token: its proof is wrong. */
  impostor?: boolean;
  /** The core refuses every client proof, as it does one made with another token. */
  closeOnProve?: boolean;
  /** Nobody listens on the endpoint. */
  refuse?: boolean;
  /** The core's handlers for the data methods. */
  handlers?: Omit<BridgeHandlers, 'bridge.hello' | 'bridge.prove'>;
}

/** A core's bridge in memory: the token file, the endpoint and a server that speaks the real NDJSON rpc. */
export function fakeBridge(options: FakeBridgeOptions = {}) {
  const platform = options.platform ?? 'darwin';
  const paths = platform === 'win32' ? win32 : posix;
  const dataDir = platform === 'win32' ? 'C:\\Users\\dev\\AppData\\Roaming\\suite' : '/Users/dev/data';
  const folder = paths.join(dataDir, 'mcp');
  const token = randomBytes(32).toString('base64url');
  const endpoint =
    platform === 'win32'
      ? `\\\\.\\pipe\\${brand.executableName}-mcp-${randomBytes(16).toString('hex')}`
      : paths.join(folder, 'bridge.sock');
  const owner =
    platform === 'win32'
      ? { uid: 0, folderMode: 0o666, fileMode: 0o666 }
      : { uid: UID, folderMode: 0o700, fileMode: 0o600 };
  const fileEntry = (text: string, mode = owner.fileMode): MemoryEntry => ({
    kind: 'file',
    mode,
    uid: owner.uid,
    text,
  });
  const files = memoryFiles({
    [folder]: { kind: 'directory', mode: owner.folderMode, uid: owner.uid },
    [paths.join(folder, 'bridge.json')]: fileEntry(JSON.stringify({ v: 1, endpoint, token, pid: 4242 })),
  });

  const state = {
    tools: options.tools ?? READ_TOOLS,
    /** Every chunk written on every connection, both ways. */
    frames: [] as string[],
    proves: [] as { root: string | null; client: { name: string; version: string | null } }[],
    /** Methods called after a successful prove. */
    calls: [] as string[],
    connections: 0,
    /** Methods the server received on a connection whose hello proof was wrong. */
    afterImpostorHello: [] as string[],
  };
  const nonces = new Map<string, { nc: string; ns: string; proven: boolean }>();
  /** Proven clients: `bridge.changed` goes to each on its own. */
  const proven = new Set<OriginPort>();

  // eslint-disable-next-line prefer-const -- the handlers below close over the server they belong to
  let server: BridgeServer;
  const guard =
    <P, R>(method: string, handler: (params: P, origin: { id: string }) => R) =>
    (params: P, context: { origin: { id: string } }): R => {
      const session = nonces.get(context.origin.id);
      if (!session?.proven) {
        if (options.impostor) state.afterImpostorHello.push(method);
        server.disconnect(context.origin as Parameters<BridgeServer['disconnect']>[0]);
        return new Promise<R>(() => undefined) as R;
      }
      state.calls.push(method);
      return handler(params, context.origin);
    };

  const data = options.handlers ?? {};
  const handlers: BridgeHandlers = {
    'bridge.hello': ({ nonce }, { origin }) => {
      if (options.impostor) state.afterImpostorHello.length = 0;
      const ns = randomBytes(32).toString('base64url');
      nonces.set(origin.id, { nc: nonce, ns, proven: false });
      const key = options.impostor ? randomBytes(32).toString('base64url') : token;
      return { nonce: ns, proof: proofOf(key, 'server', nonce, ns) };
    },
    'bridge.prove': ({ proof, client, root }, { origin }) => {
      const session = nonces.get(origin.id);
      if (!session || options.closeOnProve || proof !== proofOf(token, 'client', session.nc, session.ns)) {
        if (options.impostor) state.afterImpostorHello.push('bridge.prove');
        server.disconnect(origin);
        return new Promise(() => undefined);
      }
      session.proven = true;
      proven.add(origin);
      state.proves.push({ root, client });
      return { project: options.projectFor?.(root) ?? null, tools: state.tools };
    },
  };
  for (const [method, handler] of Object.entries(data)) {
    (handlers as Record<string, unknown>)[method] = guard(method, handler as (p: unknown) => unknown);
  }
  server = createBridgeServer({ handlers });

  const connect = (target: string): Promise<ByteStreamLike> => {
    if (options.refuse || target !== endpoint) {
      return Promise.reject(
        Object.assign(new Error(`connect ECONNREFUSED ${target}`), { code: 'ECONNREFUSED' }),
      );
    }
    const pair = byteStreamPair(state.frames);
    state.connections += 1;
    server.connect(
      streamTransport(pair.server, {
        maxInboundBytes: MCP_BRIDGE_CLIENT_LINE_MAX,
        maxOutboundBytes: MCP_BRIDGE_SERVER_LINE_MAX,
      }),
    );
    return Promise.resolve(pair.client);
  };

  return {
    platform,
    dataDir,
    folder,
    endpoint,
    token,
    files,
    connect,
    server,
    state,
    uid: platform === 'win32' ? null : UID,
    fileEntry,
    /** Offers a new tool list, as the core does when access, sources or the Project's links change. */
    change(tools: McpTool[]): void {
      state.tools = tools;
      for (const origin of proven) server.toOrigin(origin, 'bridge.changed', { tools });
    },
  };
}

export type FakeBridge = ReturnType<typeof fakeBridge>;

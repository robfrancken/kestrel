import { randomUUID } from 'node:crypto';

import {
  MCP_AGENT_NAME_MAX,
  MCP_BRIDGE_CLIENT_LINE_MAX,
  MCP_BRIDGE_SERVER_LINE_MAX,
  MCP_CLIENTS_MAX,
  suiteError,
  toSuiteError,
  type McpBridgeMethodName,
  type McpClientInfo,
  type McpTool,
  type ParamsOf,
  type MCP_BRIDGE_METHODS,
} from '@suite/contracts';
import { bridgeProof, listenLocalSocket } from '@suite/egress';
import {
  createBridgeServer,
  streamTransport,
  type BridgeHandlers,
  type OriginPort,
  type RpcTransport,
} from '@suite/rpc';

import { randomSecret, sameProof } from './token';

// WP 5.18 plan §3.1.2: the bridge's socket. Each connection says rpc's hello, then proves the token both ways: the
// client sends a nonce, the core answers with its own and HMAC(token, "server" ‖ Nc ‖ Ns), and the client, having
// checked that, answers with HMAC(token, "client" ‖ Nc ‖ Ns), its name and its folder. Anything out of order, a wrong
// proof, a window id in rpc's hello, or no proof within the handshake time closes the socket without a reply (`admit`).
// Lines are capped per direction, and so is what waits unsent for a peer that doesn't read. Proven agents take at most
// MCP_CLIENTS_MAX slots, the next is closed at prove; connections still proving have as many slots of their own, and a
// new one drops the oldest, so connections that never prove can't keep agents out (review of #427).

/** One connection to the bridge, proven or not yet. */
export interface BridgeClient {
  /** The rpc server's connection. */
  readonly rpc: OriginPort;
  /** The core's origin for this agent: its own id, no window, so prompts refuse at once (plan §3.2.4). */
  readonly origin: OriginPort;
  stage: 'hello' | 'prove' | 'proving' | 'ready';
  nonces: { client: string; server: string } | null;
  /** Set once proven. */
  info: McpClientInfo | null;
  /** The folder it gave at prove, so its Project can be found again when Projects change (#435's follow-up). */
  root: string | null;
  /** The tools last sent to it. */
  tools: McpTool[];
}

type ProveParams = ParamsOf<typeof MCP_BRIDGE_METHODS, 'bridge.prove'>;

export interface BridgeServerOptions {
  endpoint: string;
  /** The token now; rotation changes it. */
  token: () => string;
  handshakeMs: number;
  /** After a good proof: the client's Project and tools. Its info is set from what this returns. */
  accept(
    client: BridgeClient,
    params: ProveParams,
  ): Promise<{ project: McpClientInfo['project']; tools: McpTool[] }>;
  /** The methods after prove. */
  handlers: Omit<BridgeHandlers, 'bridge.hello' | 'bridge.prove'>;
  /** A connection closed, proven or not. */
  onClose(client: BridgeClient): void;
}

export interface BridgeServer {
  clients(): BridgeClient[];
  client(rpc: { id: string }): BridgeClient | null;
  /** Tells one proven client its tools changed. */
  sendTools(client: BridgeClient, tools: McpTool[]): void;
  /** Disconnects one client; it may connect and prove again. */
  disconnect(client: BridgeClient): void;
  /** Disconnects every client and keeps listening (rotation). */
  disconnectAll(): void;
  /** Disconnects every client and stops listening. The socket file is the caller's. */
  close(): Promise<void>;
}

/** Control and format characters (a right-to-left override, a zero-width space), which a label never needs. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}]/gu;

/** A label, not an identity: control and format characters out, cut to 64 characters. */
const agentName = (name: string): string =>
  name.replace(UNPRINTABLE, '').slice(0, MCP_AGENT_NAME_MAX) || 'agent';

const AGENT_VERSION_MAX = 64;

/** The client's version as it says it, cleaned as its name is; null when nothing is left. */
const agentVersion = (version: string | null): string | null =>
  version?.replace(UNPRINTABLE, '').slice(0, AGENT_VERSION_MAX) || null;

/** Bytes a socket may hold unsent for a peer that doesn't read; past them, it is closed (review of #427). */
export const BRIDGE_BUFFERED_MAX = 4 * 1024 * 1024;

/** The bridge's transport on `socket`: lines capped each way, closed once more than `bufferedMax` waits unsent. */
export function boundedSocketTransport(
  socket: Parameters<typeof streamTransport>[0] & { readonly writableLength: number },
  bufferedMax = BRIDGE_BUFFERED_MAX,
): RpcTransport {
  const transport = streamTransport(socket, {
    maxInboundBytes: MCP_BRIDGE_CLIENT_LINE_MAX,
    maxOutboundBytes: MCP_BRIDGE_SERVER_LINE_MAX,
  });
  return {
    ...transport,
    send(message) {
      if (socket.writableLength > bufferedMax) transport.close();
      else transport.send(message);
    },
  };
}

const HANDSHAKE: ReadonlySet<McpBridgeMethodName> = new Set(['bridge.hello', 'bridge.prove']);

export async function startBridgeServer(options: BridgeServerOptions): Promise<BridgeServer> {
  const clients = new Map<string, BridgeClient & { timer: NodeJS.Timeout }>();

  const proven = (): number => [...clients.values()].filter((c) => c.stage === 'ready').length;

  const rpc = createBridgeServer({
    // Results are checked against the contract, so a field nobody allow-listed never reaches an agent.
    validateResults: true,
    // A connection may say hello once, then prove once; after that, anything but those two. A bridge client has no
    // window: one whose rpc hello named one is closed.
    admit(origin, method) {
      const client = clients.get(origin.id);
      if (!client || origin.windowId !== null) return false;
      if (client.stage === 'hello') return method === 'bridge.hello';
      if (client.stage === 'prove') return method === 'bridge.prove';
      if (client.stage === 'proving') return false;
      return !HANDSHAKE.has(method as McpBridgeMethodName);
    },
    toError: (error) => toSuiteError(error),
    handlers: {
      ...options.handlers,
      'bridge.hello': ({ nonce }, { origin }) => {
        const client = clients.get(origin.id);
        if (!client) throw suiteError('INTERNAL', 'Not connected');
        const server = randomSecret();
        client.nonces = { client: nonce, server };
        client.stage = 'prove';
        return { nonce: server, proof: bridgeProof(options.token(), 'server', nonce, server) };
      },
      'bridge.prove': async (params, { origin }) => {
        const client = clients.get(origin.id);
        if (!client?.nonces) throw suiteError('INTERNAL', 'Not connected');
        client.stage = 'proving';
        const expected = bridgeProof(options.token(), 'client', client.nonces.client, client.nonces.server);
        if (!sameProof(params.proof, expected)) {
          // Disconnected first, so the error below is never sent.
          rpc.disconnect(origin);
          throw suiteError('INVALID_INPUT', 'Refused');
        }
        const accepted = await options.accept(client, params);
        if (proven() >= MCP_CLIENTS_MAX) {
          rpc.disconnect(origin);
          throw suiteError('INVALID_INPUT', 'Refused');
        }
        client.info = {
          name: agentName(params.client.name),
          version: agentVersion(params.client.version),
          project: accepted.project,
          connectedAt: new Date().toISOString(),
        };
        client.root = params.root;
        client.tools = accepted.tools;
        client.stage = 'ready';
        clearTimeout(client.timer);
        return accepted;
      },
    },
  });

  const listener = await listenLocalSocket(options.endpoint, (socket) => {
    const unproven = [...clients.values()].filter((c) => c.stage !== 'ready');
    // A Map keeps insertion order: the first is the oldest.
    if (unproven.length >= MCP_CLIENTS_MAX && unproven[0]) rpc.disconnect(unproven[0].rpc);
    const transport = boundedSocketTransport(socket);
    const origin = rpc.connect(transport);
    const client: BridgeClient & { timer: NodeJS.Timeout } = {
      rpc: origin,
      origin: { id: `mcp:${randomUUID()}`, windowId: null },
      stage: 'hello',
      nonces: null,
      info: null,
      root: null,
      tools: [],
      timer: setTimeout(() => {
        if (client.stage !== 'ready') rpc.disconnect(origin);
      }, options.handshakeMs),
    };
    client.timer.unref();
    clients.set(origin.id, client);
    transport.onClose?.(() => {
      clearTimeout(client.timer);
      if (clients.delete(origin.id)) options.onClose(client);
    });
  });

  return {
    clients: () => [...clients.values()],
    client: (origin) => clients.get(origin.id) ?? null,
    sendTools(client, tools) {
      client.tools = tools;
      rpc.toOrigin(client.rpc, 'bridge.changed', { tools });
    },
    disconnect: (client) => rpc.disconnect(client.rpc),
    disconnectAll: () => rpc.close(),
    async close() {
      rpc.close();
      await listener.close();
    },
  };
}

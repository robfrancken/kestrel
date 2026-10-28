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
import { createBridgeServer, streamTransport, type BridgeHandlers, type OriginPort } from '@suite/rpc';

import { randomSecret, sameProof } from './token';

// WP 5.18 plan §3.1.2: the bridge's socket. Each connection says rpc's hello, then proves the token both ways: the
// client sends a nonce, the core answers with its own and HMAC(token, "server" ‖ Nc ‖ Ns), and the client, having
// checked that, answers with HMAC(token, "client" ‖ Nc ‖ Ns), its name and its folder. Anything out of order, a wrong
// proof, or no proof within the handshake time closes the socket without a reply (`admit`). Lines are capped per
// direction, and the ninth connection is closed at once.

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
  /** Disconnects every client and keeps listening (rotation). */
  disconnectAll(): void;
  /** Disconnects every client and stops listening. The socket file is the caller's. */
  close(): Promise<void>;
}

/** A label, not an identity: control characters out, cut to 64 characters. */
const agentName = (name: string): string =>
  // eslint-disable-next-line no-control-regex
  name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, MCP_AGENT_NAME_MAX) || 'agent';

const HANDSHAKE: ReadonlySet<McpBridgeMethodName> = new Set(['bridge.hello', 'bridge.prove']);

export async function startBridgeServer(options: BridgeServerOptions): Promise<BridgeServer> {
  const clients = new Map<string, BridgeClient & { timer: NodeJS.Timeout }>();

  const rpc = createBridgeServer({
    // A connection may say hello once, then prove once; after that, anything but those two.
    admit(origin, method) {
      const client = clients.get(origin.id);
      if (!client) return false;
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
        client.info = {
          name: agentName(params.client.name),
          version: params.client.version,
          project: accepted.project,
          connectedAt: new Date().toISOString(),
        };
        client.tools = accepted.tools;
        client.stage = 'ready';
        clearTimeout(client.timer);
        return accepted;
      },
    },
  });

  const listener = await listenLocalSocket(options.endpoint, (socket) => {
    if (clients.size >= MCP_CLIENTS_MAX) {
      socket.destroy();
      return;
    }
    const transport = streamTransport(socket, {
      maxInboundBytes: MCP_BRIDGE_CLIENT_LINE_MAX,
      maxOutboundBytes: MCP_BRIDGE_SERVER_LINE_MAX,
    });
    const origin = rpc.connect(transport);
    const client: BridgeClient & { timer: NodeJS.Timeout } = {
      rpc: origin,
      origin: { id: `mcp:${randomUUID()}`, windowId: null },
      stage: 'hello',
      nonces: null,
      info: null,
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
    disconnectAll: () => rpc.close(),
    async close() {
      rpc.close();
      await listener.close();
    },
  };
}

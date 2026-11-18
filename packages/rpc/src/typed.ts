import {
  CONTRACT_VERSION,
  CORE_EVENTS,
  CORE_METHODS,
  MAIN_EVENTS,
  MAIN_METHODS,
  MCP_BRIDGE_EVENTS,
  MCP_BRIDGE_METHODS,
  type EventCatalog,
  type MethodCatalog,
} from '@suite/contracts';

import { createRpcClient, type RpcClient } from './client';
import { createRpcServer, type Handlers, type RpcServer, type RpcServerOptions } from './server';
import type { RpcTransport } from './transport';

// The concrete APIs (spec 01 §2.4): renderer → core over a window port, core → main over the parent port, and (WP 5.18)
// suite-mcp → core over the MCP bridge's local socket.

export type CoreClient = RpcClient<typeof CORE_METHODS, typeof CORE_EVENTS>;
export type CoreHandlers = Handlers<typeof CORE_METHODS, typeof CORE_EVENTS>;
export type CoreServer = RpcServer<typeof CORE_EVENTS>;

export type MainClient = RpcClient<typeof MAIN_METHODS, typeof MAIN_EVENTS>;
export type MainHandlers = Handlers<typeof MAIN_METHODS, typeof MAIN_EVENTS>;
export type MainServer = RpcServer<typeof MAIN_EVENTS>;

export type BridgeClient = RpcClient<typeof MCP_BRIDGE_METHODS, typeof MCP_BRIDGE_EVENTS>;
export type BridgeHandlers = Handlers<typeof MCP_BRIDGE_METHODS, typeof MCP_BRIDGE_EVENTS>;
export type BridgeServer = RpcServer<typeof MCP_BRIDGE_EVENTS>;

export interface CoreClientOptions {
  windowId?: string;
  /** Validate every result against the catalog (spec 02 §4.5: tests only). */
  validateResults?: boolean;
}

/** The renderer's typed client: `core.connections.list()`, `core.on('connection.state', …)` (spec 02 §4.3–4.4). */
export function createCoreClient(transport: RpcTransport, options: CoreClientOptions = {}): CoreClient {
  return createRpcClient({
    transport,
    methods: CORE_METHODS,
    events: CORE_EVENTS,
    contractVersion: CONTRACT_VERSION,
    ...options,
  });
}

/** The core's client for `main.*` over its parent port (spec 02 §5.21). */
export function createMainClient(
  transport: RpcTransport,
  options: { validateResults?: boolean } = {},
): MainClient {
  return createRpcClient({
    transport,
    methods: MAIN_METHODS,
    events: MAIN_EVENTS,
    contractVersion: CONTRACT_VERSION,
    ...options,
  });
}

type ServerOptions<C extends MethodCatalog, E extends EventCatalog> = Pick<
  RpcServerOptions<C, E>,
  'handlers' | 'toError' | 'validateResults' | 'admit'
>;
export type CoreServerOptions = ServerOptions<typeof CORE_METHODS, typeof CORE_EVENTS>;
export type MainServerOptions = ServerOptions<typeof MAIN_METHODS, typeof MAIN_EVENTS>;
export type BridgeServerOptions = ServerOptions<typeof MCP_BRIDGE_METHODS, typeof MCP_BRIDGE_EVENTS>;

/** The core's server for window ports. Methods without a handler answer UNSUPPORTED. */
export function createCoreServer(options: CoreServerOptions): CoreServer {
  return createRpcServer({
    methods: CORE_METHODS,
    events: CORE_EVENTS,
    contractVersion: CONTRACT_VERSION,
    ...options,
  });
}

/** The main process's server for `main.*` on the core's parent port. */
export function createMainServer(options: MainServerOptions): MainServer {
  return createRpcServer({
    methods: MAIN_METHODS,
    events: MAIN_EVENTS,
    contractVersion: CONTRACT_VERSION,
    ...options,
  });
}

/** suite-mcp's client for `bridge.*` over the MCP bridge's socket (WP 5.18). */
export function createBridgeClient(
  transport: RpcTransport,
  options: { validateResults?: boolean } = {},
): BridgeClient {
  return createRpcClient({
    transport,
    methods: MCP_BRIDGE_METHODS,
    events: MCP_BRIDGE_EVENTS,
    contractVersion: CONTRACT_VERSION,
    ...options,
  });
}

/** The core's server for `bridge.*` on each MCP bridge connection: it serves that catalog and nothing else. */
export function createBridgeServer(options: BridgeServerOptions): BridgeServer {
  return createRpcServer({
    methods: MCP_BRIDGE_METHODS,
    events: MCP_BRIDGE_EVENTS,
    contractVersion: CONTRACT_VERSION,
    ...options,
  });
}

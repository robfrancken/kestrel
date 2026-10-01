import {
  CONTRACT_VERSION,
  CORE_EVENTS,
  CORE_METHODS,
  MAIN_EVENTS,
  MAIN_METHODS,
  type EventCatalog,
  type MethodCatalog,
} from '@freetable/contracts';

import { createRpcClient, type RpcClient } from './client';
import { createRpcServer, type Handlers, type RpcServer, type RpcServerOptions } from './server';
import type { RpcTransport } from './transport';

// The two concrete APIs (spec 01 §2.4): renderer → core over a window port, and core → main over the parent port.

export type CoreClient = RpcClient<typeof CORE_METHODS, typeof CORE_EVENTS>;
export type CoreHandlers = Handlers<typeof CORE_METHODS, typeof CORE_EVENTS>;
export type CoreServer = RpcServer<typeof CORE_EVENTS>;

export type MainClient = RpcClient<typeof MAIN_METHODS, typeof MAIN_EVENTS>;
export type MainHandlers = Handlers<typeof MAIN_METHODS, typeof MAIN_EVENTS>;
export type MainServer = RpcServer<typeof MAIN_EVENTS>;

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
  'handlers' | 'toError' | 'validateResults'
>;
export type CoreServerOptions = ServerOptions<typeof CORE_METHODS, typeof CORE_EVENTS>;
export type MainServerOptions = ServerOptions<typeof MAIN_METHODS, typeof MAIN_EVENTS>;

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

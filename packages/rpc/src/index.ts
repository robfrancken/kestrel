// @suite/rpc: the RPC protocol of spec 02 §4 over any message transport.
export { createRpcClient } from './client';
export type { CallOptions, MethodTree, RpcClient, RpcClientControls, RpcClientOptions } from './client';
export { parseRpcMessage } from './protocol';
export type { RpcMessage } from './protocol';
export { createRpcServer } from './server';
export type {
  EventsRouted,
  Handler,
  HandlerContext,
  Handlers,
  OriginPort,
  RpcServer,
  RpcServerOptions,
} from './server';
export { createMemoryPair, electronPortTransport, messagePortTransport, streamTransport } from './transport';
export type { ByteStreamLike, ElectronPortLike, RpcTransport } from './transport';
export {
  createBridgeClient,
  createBridgeServer,
  createCoreClient,
  createCoreServer,
  createMainClient,
  createMainServer,
} from './typed';
export type {
  BridgeClient,
  BridgeHandlers,
  BridgeServer,
  BridgeServerOptions,
  CoreClient,
  CoreClientOptions,
  CoreHandlers,
  CoreServer,
  CoreServerOptions,
  MainClient,
  MainHandlers,
  MainServer,
  MainServerOptions,
} from './typed';

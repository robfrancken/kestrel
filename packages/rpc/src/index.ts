// @freetable/rpc: the RPC protocol of spec 02 §4 over any message transport.
export { parseRpcMessage } from './protocol';
export type { RpcMessage } from './protocol';
export { createMemoryPair, electronPortTransport, messagePortTransport } from './transport';
export type { ElectronPortLike, RpcTransport } from './transport';

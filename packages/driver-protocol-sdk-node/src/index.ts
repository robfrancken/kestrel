// @suite/driver-protocol-sdk-node: serves external driver protocol 1.0 (WP 5.1 §3.9, docs/protocols/external-driver.md)
// for a driver written in Node. The driver implements the same DriverDescriptor a built-in driver does; the SDK
// answers the host's requests with it, over the process's stdin and stdout (`serveStdio`) or any ProtocolTransport
// (`serveDriver`). Imports only @suite/driver-api, @suite/contracts and node:* modules. Not published to npm.
export type { ServedEngine } from './context';
export { splitRows } from './execute';
export { serveDriver, type ServeOptions } from './server';
export { serveStdio, serveStreams, type StdioStreams } from './stdio';

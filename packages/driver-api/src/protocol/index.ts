// @suite/driver-api/protocol: external driver protocol 1.0 (WP 5.1, docs/protocols/external-driver.md). What both ends
// must agree on: the messages and their schemas, the limits, the framing and the transports over it, the manifest, the
// dialect profile and the error mapping. The host's client lives in the core, the server in the Node SDK. Only
// @suite/contracts and zod are imported, and no node:* module.
export {
  DRIVER_ERROR_CODES,
  fromJsonRpcError,
  JSON_RPC_CODES,
  toJsonRpcError,
  type DriverErrorCode,
} from './errors';
export { createNdjsonDecoder, encodeNdjson, type NdjsonDecoder } from './framing';
export {
  INITIAL_CREDIT,
  MAX_ARRAY_DEPTH,
  MAX_COLUMNS,
  MAX_MESSAGE_BYTES,
  MAX_PENDING_WRITE_BYTES,
} from './limits';
export {
  DRIVER_PLATFORMS,
  DriverManifestSchema,
  EXTERNAL_DRIVER_FEATURES,
  ExternalCapabilitiesSchema,
  ExternalEngineInfoSchema,
  MANIFEST_FILE_NAME,
  type DriverManifest,
  type DriverPlatform,
  type ExternalEngineInfo,
  type ManifestEngine,
} from './manifest';
export {
  DRIVER_NOTIFICATIONS,
  HOST_NOTIFICATIONS,
  IntrospectionStatementSchema,
  JsonRpcNotificationSchema,
  JsonRpcRequestSchema,
  JsonRpcResponseSchema,
  parseRows,
  PROTOCOL_METHODS,
  ServerInfoSchema,
  WireConnectParamsSchema,
  type DriverNotification,
  type HostNotification,
  type ProtocolMethod,
  type WireConnectParams,
} from './messages';
export {
  DialectProfileSchema,
  LEXER_QUOTING,
  LITERAL_KINDS,
  type DialectProfile,
  type LiteralKind,
  type LiteralRule,
} from './profile';
export {
  createMemoryTransportPair,
  createStreamTransport,
  type ByteInput,
  type ProtocolTransport,
  type TextOutput,
} from './transport';
export {
  EXTERNAL_DRIVER_PROTOCOL_VERSION,
  negotiateProtocol,
  PROTOCOL_VERSION_PATTERN,
  protocolCompatible,
} from './version';

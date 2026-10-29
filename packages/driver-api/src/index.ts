// @suite/driver-api: the driver interfaces of spec 02 §7 and FakeDriver, an in-memory driver for tests.
// The conformance suite and external driver protocol 1.0 are separate entry points: @suite/driver-api/conformance and
// @suite/driver-api/protocol.
export * from './fake';
export { reportStatement } from './report';
export type {
  ConformanceFixture,
  ConnectParams,
  Dialect,
  DriverDescriptor,
  DriverSession,
  ExecuteOptions,
  ExecuteResult,
  IntrospectionStatement,
  IntrospectOptions,
  Introspector,
  MaybePromise,
  ServerInfo,
  SqlDialect,
  StructureStatements,
  TestEnv,
} from './types';

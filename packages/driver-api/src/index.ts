// @suite/driver-api: the driver interfaces of spec 02 §7 and FakeDriver, an in-memory driver for tests.
// The conformance suite is a separate entry point: @suite/driver-api/conformance.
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
  ServerInfo,
  SqlDialect,
  TestEnv,
} from './types';

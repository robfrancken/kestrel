// @freetable/driver-api: the driver interfaces of spec 02 §7 and FakeDriver, an in-memory driver for tests.
// The conformance suite is a separate entry point: @freetable/driver-api/conformance.
export * from './fake';
export type {
  ConformanceFixture,
  ConnectParams,
  Dialect,
  DriverDescriptor,
  DriverSession,
  ExecuteOptions,
  ExecuteResult,
  Introspector,
  ServerInfo,
  SqlDialect,
  TestEnv,
} from './types';

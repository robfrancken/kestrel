// @suite/mock-core: an in-memory core that implements the whole RPC API (spec 02 §5) and runs in a browser, so
// UI work proceeds without Electron or a database (spec 01 §5.3, 03 §13). Component tests use ./testing.
export { createMockCore } from './runtime/core';
export type { MockCore, MockCoreOptions } from './runtime/core';
export type { StorageLike } from './runtime/persist';
export { SCENARIO_NAMES, scenarioFromSearch } from './fixtures/scenarios';
export type { ScenarioName } from './fixtures/scenarios';
export { CONNECTION_IDS, GROUP_IDS } from './fixtures/connections';
export { MOCK_SYNC_PASSPHRASE } from './runtime/sync';
export { PROJECT_IDS, SAVED_SERVER_IDS } from './fixtures/projects';

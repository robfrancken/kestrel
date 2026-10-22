import type { CoreClient } from '@suite/rpc';

import { createMockCore, type MockCoreOptions } from '../runtime/core';

// @suite/mock-core/testing: a typed core client for component tests (spec 04 §4).

export { createMockCore } from '../runtime/core';
export type { MockCore, MockCoreOptions } from '../runtime/core';
export { CONNECTION_IDS, GROUP_IDS } from '../fixtures/connections';
export { FAKE_FOLDERS, PROJECT_IDS, SAVED_SERVER_IDS } from '../fixtures/projects';
// Deploy Phase 2 (deploy Phase 2 plan §5.7): the deploy scenario's fleet Servers, web-1 and web-2.
export { DEPLOY_SERVER_IDS } from '../applets/deploy/fixtures';
export { MOCK_SQL_FILE_PATHS, MOCK_SQL_FOLDER } from '../fixtures/files';
// The review applet's GitHub (review design §5.2): the fake GitHub (`@suite/fake-github`) serves the same data.
export {
  fixtureRepos as reviewFixtureRepos,
  type MockPull as ReviewFixturePull,
  type MockRepo as ReviewFixtureRepo,
} from '../fixtures/review';
export { MOCK_LOGIN } from '../runtime/accounts';

export interface MockCoreClientOptions extends MockCoreOptions {
  windowId?: string;
}

/**
 * A core client wired to a fresh mock core over an in-memory port. Results are validated against the catalog, so a
 * mock that drifts from the contract fails the test that saw it.
 */
export function createMockCoreClient(options: MockCoreClientOptions = {}): CoreClient {
  const { windowId, ...core } = options;
  return createMockCore({ validateResults: true, ...core }).createClient({
    validateResults: true,
    ...(windowId === undefined ? {} : { windowId }),
  });
}

import type { CoreClient } from '@suite/rpc';

import { createMockCore, type MockCoreOptions } from '../runtime/core';

// @suite/mock-core/testing: a typed core client for component tests (spec 04 §4).

export { createMockCore } from '../runtime/core';
export type { MockCore, MockCoreOptions } from '../runtime/core';
export { CONNECTION_IDS, GROUP_IDS } from '../fixtures/connections';
export { FAKE_FOLDERS, PROJECT_IDS, SAVED_SERVER_IDS } from '../fixtures/projects';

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

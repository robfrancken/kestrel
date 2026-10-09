import type { ConnectionConfig } from '@suite/contracts';
import { createFakeDriver, type DriverDescriptor } from '@suite/driver-api';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach } from 'vitest';

import {
  createMemoryStore,
  silentLogger,
  startCore,
  type CoreHandle,
  type StartCoreOptions,
} from '../../src';
import type { OriginPort } from '../../src/services';
import { connectionConfig, fakeMain } from '../runtime/fakes';

// A core with one FakeDriver connection, for the safety and query handler tests.

const paths = { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' };
const handles: CoreHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
});

export const PASSWORD = 'safety-pw-61';

export function connectWindow(core: CoreHandle, windowId = 'w1'): { client: CoreClient; origin: OriginPort } {
  const [client, server] = createMemoryPair();
  const origin = core.connect(server);
  return { client: createCoreClient(client, { windowId, validateResults: true }), origin };
}

export function startWithConnection(
  options: {
    config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
    descriptor?: (fake: ReturnType<typeof createFakeDriver>) => DriverDescriptor;
    core?: Partial<StartCoreOptions>;
    fake?: Parameters<typeof createFakeDriver>[0];
  } = {},
) {
  const fake = createFakeDriver({ password: PASSWORD, ...options.fake });
  const store = createMemoryStore();
  store.connections.save(connectionConfig(options.config));
  store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
  const core = startCore({
    parentPort: null,
    paths,
    store,
    logger: silentLogger,
    validateResults: true,
    drivers: [options.descriptor ? options.descriptor(fake) : fake.descriptor],
    main: fakeMain().main,
    ...options.core,
  });
  handles.push(core);
  return { core, fake, store, ...connectWindow(core) };
}

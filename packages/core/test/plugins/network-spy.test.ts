import net from 'node:net';

import { createFakeDriver } from '@suite/driver-api';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { runtimeInternals } from '#core/runtime/internals';
import { sampleIndex, startFakeRegistry, type FakeRegistry } from './fixtures/fake-registry';

// WP 5.2 Review focus 5: the registry is the plugin manager's only network call, and it happens only when the Drivers
// page asks. Starting, listing drivers and reading the cache open nothing; `stale` makes exactly one request.

let registry: FakeRegistry;
const handles: CoreHandle[] = [];
beforeEach(async () => {
  registry = await startFakeRegistry();
});
afterEach(async () => {
  for (const handle of handles.splice(0)) handle.close();
  await registry.close();
  vi.restoreAllMocks();
});

function start() {
  const store = createMemoryStore();
  store.settings.set('plugins.registryUrl', registry.url);
  // A cached list, fetched long enough ago that `stale` asks again.
  const bytes = registry.publish(sampleIndex(registry.origin, { now: new Date(), sequence: 7 }));
  store.pluginRegistryCache.put({
    url: registry.url,
    registryBytes: bytes,
    keyId: registry.keyId('active'),
    sequence: 7,
    fetchedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  });
  const core = startCore({
    parentPort: null,
    paths: { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' },
    store,
    logger: silentLogger,
    validateResults: true,
    drivers: [createFakeDriver().descriptor],
    plugins: { registryKeys: registry.keys(), artifactOrigin: registry.origin },
  });
  handles.push(core);
  const [client, server] = createMemoryPair();
  core.connect(server);
  return { client: createCoreClient(client, { windowId: 'w1', validateResults: true }), core };
}

describe('the plugin manager on the network', () => {
  it('opens nothing at start, listing drivers or reading the cache; stale fetches registry.json once', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const connectSpy = vi.spyOn(net.Socket.prototype, 'connect');
    const { client, core } = start();
    const gate = runtimeInternals(core.services).egress;
    const allow = vi.spyOn(gate, 'allow');
    const gateFetch = vi.spyOn(gate, 'fetch');

    await client.drivers.list();
    await client.plugins.installed({}).catch(() => undefined);
    const cached = await client.plugins.index({ refresh: 'never' });
    expect(cached).toMatchObject({ state: 'cached' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(allow).not.toHaveBeenCalled();
    expect(connectSpy).not.toHaveBeenCalled();
    expect(registry.requests).toEqual([]);

    const fresh = await client.plugins.index({ refresh: 'stale' });
    expect(fresh.problem).toBeNull();
    expect(registry.requests).toEqual([{ method: 'GET', path: '/registry.json' }]);
    expect(gateFetch).toHaveBeenCalledTimes(1);
    expect(gateFetch.mock.calls[0]?.[3]).toEqual({ redirect: 'error', ownRulesOnly: true });
    expect(allow).toHaveBeenCalledTimes(1);
    // The spies do see a request when one is made.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(connectSpy).toHaveBeenCalled();
  });
});

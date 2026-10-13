import { createMemoryPair } from '@suite/rpc';
import { describe, expect, it, vi } from 'vitest';

import { createMemoryStore, silentLogger, startCore } from '../../src';
import { closeHooks, onLifecycle, releaseOriginHooks } from '../../src/runtime/lifecycle';
import type { CoreServices } from '../../src/services';

// Applet-agnostic lifecycle hooks: window close and core shutdown.

const fakeServices = () => ({ logger: silentLogger }) as unknown as CoreServices;
const origin = { id: 7 } as never;

describe('lifecycle hooks', () => {
  it('calls every hook, even after one throws, and unregisters', async () => {
    const services = fakeServices();
    const a = {
      releaseOrigin: vi.fn(() => Promise.reject(new Error('boom'))),
      close: vi.fn(() => {
        throw new Error('x');
      }),
    };
    const b = { releaseOrigin: vi.fn(), close: vi.fn() };
    onLifecycle(services, a);
    const off = onLifecycle(services, b);
    await releaseOriginHooks(services, origin);
    closeHooks(services);
    expect(a.releaseOrigin).toHaveBeenCalledWith(origin);
    expect(b.releaseOrigin).toHaveBeenCalledWith(origin);
    expect(b.close).toHaveBeenCalledTimes(1);
    off();
    await releaseOriginHooks(services, origin);
    closeHooks(services);
    expect(b.releaseOrigin).toHaveBeenCalledTimes(1);
    expect(b.close).toHaveBeenCalledTimes(1);
  });

  it('keeps each core’s hooks apart', async () => {
    const one = fakeServices();
    const hooks = { close: vi.fn() };
    onLifecycle(one, hooks);
    closeHooks(fakeServices());
    expect(hooks.close).not.toHaveBeenCalled();
  });

  it('runs on window close and on core close', async () => {
    const core = startCore({
      parentPort: null,
      paths: { dataDir: '/x', tempDir: '/x', logsDir: '/x' },
      store: createMemoryStore(),
      logger: silentLogger,
    });
    const hooks = { releaseOrigin: vi.fn(), close: vi.fn() };
    onLifecycle(core.services, hooks);
    const [client, server] = createMemoryPair();
    const connected = core.connect(server);
    client.close();
    await vi.waitFor(() => expect(hooks.releaseOrigin).toHaveBeenCalledWith(connected));
    core.close();
    expect(hooks.close).toHaveBeenCalledTimes(1);
  });
});

import { describe, expect, it, vi } from 'vitest';

import { cloudTunnelsOf, registerInternals } from '#core/runtime/internals';
import { createCloudTunnels } from '#core/tunnels/cloud-tunnels';
import { closeHooks } from '#core/runtime/lifecycle';
import type { CoreServices } from '#core/services';

// WP 5.19 §3.4.1: when the core closes, every cloud tunnel's child is signalled synchronously, before the applets' hooks.

const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };

describe('the close hook', () => {
  it("kills every live cloud tunnel's tree synchronously", () => {
    const connections = {} as Parameters<typeof registerInternals>[0];
    registerInternals(connections, {} as never, {} as never, {} as never, createCloudTunnels({} as never));
    const services = { connections, logger } as unknown as CoreServices;
    const tunnels = cloudTunnelsOf(services);
    if (!tunnels) throw new Error('expected the runtime to have cloud tunnels');
    const killAll = vi.spyOn(tunnels, 'killAll');
    closeHooks(services);
    expect(killAll).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a core with no runtime', () => {
    const services = { connections: {}, logger } as unknown as CoreServices;
    expect(() => closeHooks(services)).not.toThrow();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

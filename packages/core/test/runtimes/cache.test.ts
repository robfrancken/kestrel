import type { NodeRuntime, PhpRuntime } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { runtimeCache, type DiscoveredRuntimes } from '#core/runtimes/cache';

// Local sites design §6.1: discovery runs once for the core's lifetime; `refresh` runs it again.

const php: PhpRuntime = {
  binary: '/usr/bin/php',
  version: '8.3.0',
  source: 'system',
  wrapper: null,
  usable: true,
};
const node: NodeRuntime = {
  binary: '/usr/bin/node',
  version: '20.11.0',
  source: 'system',
  wrapper: null,
  usable: true,
};

describe('runtimeCache', () => {
  it('discovers once, and again on refresh', async () => {
    const discover = vi.fn(() => Promise.resolve({ php: [php], node: [node] }));
    const discoverRuntimes = runtimeCache(discover);
    expect(await discoverRuntimes()).toEqual({ php: [php], node: [node] });
    await Promise.all([discoverRuntimes(), discoverRuntimes({})]);
    expect(discover).toHaveBeenCalledTimes(1);
    await discoverRuntimes({ refresh: true });
    expect(discover).toHaveBeenCalledTimes(2);
  });

  it('does not keep a discovery that failed', async () => {
    const discover = vi
      .fn<() => Promise<DiscoveredRuntimes>>()
      .mockRejectedValueOnce(new Error('EACCES'))
      .mockResolvedValue({ php: [], node: [] });
    const discoverRuntimes = runtimeCache(discover);
    await expect(discoverRuntimes()).rejects.toThrow('EACCES');
    expect(await discoverRuntimes()).toEqual({ php: [], node: [] });
  });
});

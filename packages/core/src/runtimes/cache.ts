import type { NodeRuntime, PhpRuntime } from '@suite/contracts';

import { nodeRuntimes } from './node';
import { phpRuntimes } from './php';

// Local sites design §6.1: discovery runs every candidate's version check, so it runs once for the core's lifetime;
// `sites.runtimes({ refresh: true })` runs it again.

export interface DiscoveredRuntimes {
  php: PhpRuntime[];
  node: NodeRuntime[];
}

export type DiscoverRuntimes = (options?: { refresh?: boolean }) => Promise<DiscoveredRuntimes>;

/** Keeps `discover`'s answer until a refresh; a discovery that failed is not kept. */
export function runtimeCache(discover: () => Promise<DiscoveredRuntimes>): DiscoverRuntimes {
  let cached: Promise<DiscoveredRuntimes> | null = null;
  return (options = {}) => {
    if (cached === null || options.refresh === true) {
      const discovery = discover();
      cached = discovery;
      discovery.catch(() => {
        if (cached === discovery) cached = null;
      });
    }
    return cached;
  };
}

/** The PHP and Node runtimes on this machine. */
export const discoverRuntimes: DiscoverRuntimes = runtimeCache(async () => {
  const [php, node] = await Promise.all([phpRuntimes(), nodeRuntimes()]);
  return { php, node };
});

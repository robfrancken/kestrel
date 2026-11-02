import { suiteError } from '@suite/contracts';

import { startCloudTunnel, type CloudTunnel, type SupervisorDeps, type TunnelSpec } from './supervisor';

// The core's live cloud tunnels (WP 5.19 §3.4.1): the close hook signals every child's process group synchronously,
// and leaves the tracked rows for the next start's killLeftovers to check. `hosts` and `open` build a tunnel from a
// connection's config once WP 5.19 PR 6 has the providers (PRs 3 and 4); until then they refuse.

export interface CloudTunnels {
  /** Starts a tunnel and keeps it until it closes. */
  start(spec: TunnelSpec, deps: SupervisorDeps): Promise<CloudTunnel>;
  /** The core is closing: every live child's tree is signalled now, without waiting. */
  killAll(): void;
  hosts(): Promise<never>;
  open(): Promise<never>;
}

const notYet = (): Promise<never> =>
  Promise.reject(
    suiteError('UNSUPPORTED', 'Cloud tunnels arrive with WP 5.19 PR 6', { data: { reason: 'tunnel' } }),
  );

export function createCloudTunnels(): CloudTunnels {
  const live = new Set<CloudTunnel>();
  return {
    async start(spec, deps) {
      let started: CloudTunnel | null = null;
      try {
        return await startCloudTunnel(spec, {
          ...deps,
          // Kept from before its first child starts, so killAll reaches a start in flight (review of #490, M2).
          onCreated(tunnel) {
            started = tunnel;
            live.add(tunnel);
            deps.onCreated?.(tunnel);
          },
          onEvent(event) {
            if (event.type === 'closed' && started) live.delete(started);
            deps.onEvent(event);
          },
        });
      } catch (error) {
        if (started) live.delete(started);
        throw error;
      }
    },
    killAll() {
      for (const tunnel of live) tunnel.killNow();
    },
    hosts: notYet,
    open: notYet,
  };
}

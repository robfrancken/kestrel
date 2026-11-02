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
      const tunnel = await startCloudTunnel(spec, {
        ...deps,
        onEvent(event) {
          if (event.type === 'closed' && started) live.delete(started);
          deps.onEvent(event);
        },
      });
      started = tunnel;
      if (tunnel.state() !== 'closed') live.add(tunnel);
      return tunnel;
    },
    killAll() {
      for (const tunnel of live) tunnel.killNow();
    },
    hosts: notYet,
    open: notYet,
  };
}

import type { Socket } from 'node:net';

import type { AuthConfig, TunnelConfig } from '@suite/contracts';
import type { Target } from '@suite/egress';

import type { HostRule } from '#core/egress/owners';
import { programApprover } from '#core/programs/approve';
import type { Logger, MainClient } from '#core/services';
import type { AppStore } from '#core/store/types';
import { awsRegion, ssmHosts, ssmPluginWarning, ssmTunnelSpec } from './aws-ssm';
import {
  cloudSqlHosts,
  cloudSqlProxySpec,
  cloudSqlTunnelOf,
  type CloudSqlProxyTunnel,
} from './cloud-sql-proxy';
import { kubeServer, kubeTunnelSpec } from './kubernetes';
import {
  startCloudTunnel,
  type CloudTunnel,
  type CloudTunnelEvent,
  type SupervisorDeps,
  type TunnelSpec,
} from './supervisor';
import { cloudToolSearch, cloudToolStatus, ensureCloudTool } from './tools';

// The core's live cloud tunnels (WP 5.19 §3.4.1, §3.8): the close hook signals every child's process group synchronously,
// and leaves the tracked rows for the next start's killLeftovers to check. `prepare` finds and approves a connection's
// tools on the asking window and works out the hosts they're expected to reach, before anything starts, so the open
// registers them in its one rule set (approval change 1); `open` then starts the tunnel, noting those hosts in the
// ledger at each start and restart. The tools reach them on their own: the rows are expected hosts, not observed traffic.

export interface CloudTunnelsDeps {
  store: Pick<AppStore, 'settings' | 'trackedProcesses' | 'programApprovals'>;
  main: MainClient;
  logger: Logger;
  /** The core's environment and home; default `process.env` and the user's. */
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
}

/**
 * The cloud tunnel a connection runs: its own (a kubeconfig's real path checked, connection-files.ts), or the Cloud SQL
 * Auth Proxy its sign-in names (B10). Never both: `cloudConflict` refuses that.
 */
export const cloudTunnelOf = (config: {
  tunnel?: TunnelConfig | null;
  auth?: AuthConfig | null;
}): TunnelConfig | CloudSqlProxyTunnel | null => config.tunnel ?? cloudSqlTunnelOf(config.auth);

export interface CloudTunnelRequest {
  /** The connection's cloud tunnel (`cloudTunnelOf`). */
  tunnel: TunnelConfig | CloudSqlProxyTunnel;
  /** The connection's id, or a test's owner for an unsaved draft. */
  connectionId: string;
  /** The asking window, which approves a configured tool; null shows it on the focused one. */
  windowId: string | null;
  /** Aborts finding the tools; the tunnel's own life is `open`'s signal. */
  signal: AbortSignal;
  /** The connection's `cloudSecret`: a typed AWS access key's secret. */
  secret(): Promise<string | null>;
  /** The connection's gated socket factory (loopback, exempt). */
  socket: () => Socket;
  /** How long a socket waits for a (re)starting child: the connection timeout. */
  waitMs: number;
  onEvent(event: CloudTunnelEvent): void;
  /** Lists the hosts in the ledger under the connection, reason `tunnel`: called at each start. */
  noteHosts(hosts: Target[]): void;
}

export interface PreparedCloudTunnel {
  /** The hosts the tools are expected to reach, for the open's one rule set. */
  hosts: HostRule[];
  label: string;
  /** Q13: an old Session Manager plugin's warning, or null. */
  warning: string | null;
  /** Starts the tunnel; it closes when `signal` aborts or it's closed. */
  open(signal: AbortSignal): Promise<CloudTunnel>;
}

export interface CloudTunnels {
  /** Starts a tunnel and keeps it until it closes. */
  start(spec: TunnelSpec, deps: SupervisorDeps): Promise<CloudTunnel>;
  /** The connection's tools, approved, and the hosts they're expected to reach; nothing runs yet but the lookups. */
  prepare(request: CloudTunnelRequest): Promise<PreparedCloudTunnel>;
  /** The core is closing: every live child's tree is signalled now, without waiting. */
  killAll(): void;
}

export function createCloudTunnels(deps: CloudTunnelsDeps): CloudTunnels {
  const live = new Set<CloudTunnel>();
  const where = {
    ...(deps.env ? { env: deps.env } : {}),
    ...(deps.home ? { home: deps.home } : {}),
    ...(deps.platform ? { platform: deps.platform } : {}),
  };

  const start: CloudTunnels['start'] = async (spec, supervisor) => {
    let started: CloudTunnel | null = null;
    try {
      return await startCloudTunnel(spec, {
        ...supervisor,
        // Kept from before its first child starts, so killAll reaches a start in flight (review of #490, M2).
        onCreated(tunnel) {
          started = tunnel;
          live.add(tunnel);
          supervisor.onCreated?.(tunnel);
        },
        onEvent(event) {
          if (event.type === 'closed' && started) live.delete(started);
          supervisor.onEvent(event);
        },
      });
    } catch (error) {
      if (started) live.delete(started);
      throw error;
    }
  };

  /** The spec and the hosts for the request's tunnel, its tools found and approved. */
  const specOf = async (
    request: CloudTunnelRequest,
  ): Promise<{ spec: TunnelSpec; hosts: HostRule[]; warning: string | null }> => {
    const search = cloudToolSearch(deps.store.settings.get());
    const approve = programApprover({ windowId: request.windowId, signal: request.signal }, deps);
    const tool = (name: Parameters<typeof ensureCloudTool>[0]) =>
      ensureCloudTool(name, { search, approve, phase: 'tunnel' });
    const { tunnel } = request;
    if (tunnel.kind === 'cloudSqlProxy') {
      const proxy = await tool('cloudSqlProxy');
      return {
        spec: cloudSqlProxySpec(tunnel, { launch: proxy, connectionId: request.connectionId, ...where }),
        hosts: cloudSqlHosts(),
        warning: null,
      };
    }
    if (tunnel.kind === 'awsSsm') {
      const aws = await tool('aws');
      const plugin = await tool('sessionManagerPlugin');
      const secret = tunnel.accessKeyId === null ? null : await request.secret();
      const region = await awsRegion(tunnel, aws, { signal: request.signal, ...where });
      const spec = ssmTunnelSpec(tunnel, {
        launch: { aws, plugin },
        secret,
        region,
        connectionId: request.connectionId,
        socket: request.socket,
        ...where,
      });
      const status = await cloudToolStatus('sessionManagerPlugin', search, {
        approve,
        signal: request.signal,
        ...(deps.env ? { env: deps.env } : {}),
      });
      return {
        spec,
        hosts: region === null ? [] : ssmHosts(region),
        warning: ssmPluginWarning(status.version),
      };
    }
    const kubectl = await tool('kubectl');
    const spec = kubeTunnelSpec(tunnel, {
      launch: kubectl,
      kubeconfig: tunnel.kubeconfig,
      connectionId: request.connectionId,
      ...where,
    });
    const server = await kubeServer(kubectl, tunnel.kubeconfig, tunnel.context, {
      signal: request.signal,
      ...where,
    });
    return { spec, hosts: server === null ? [] : [server], warning: null };
  };

  return {
    start,
    async prepare(request) {
      const { spec, hosts, warning } = await specOf(request);
      const targets = hosts.flatMap((rule): Target[] =>
        rule.port === undefined ? [] : [{ host: rule.host, port: rule.port, protocol: rule.protocol }],
      );
      return {
        hosts,
        label: spec.label,
        warning,
        open: (signal) =>
          start(
            {
              ...spec,
              // Called at each start and restart: the ledger lists the hosts the tool is about to reach.
              argsFor: (innerPort) => {
                request.noteHosts(targets);
                return spec.argsFor(innerPort);
              },
            },
            {
              tracked: deps.store.trackedProcesses,
              logger: deps.logger,
              socket: request.socket,
              waitMs: request.waitMs,
              onEvent: (event) => request.onEvent(event),
              signal,
            },
          ),
      };
    },
    killAll() {
      for (const tunnel of live) tunnel.killNow();
    },
  };
}

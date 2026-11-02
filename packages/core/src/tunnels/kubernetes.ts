import type { TunnelConfig } from '@suite/contracts';

import type { HostRule } from '#core/egress/owners';
import { kubectlEnvironment, toolCwd } from './env';
import { kubeConfigView, type KubeOneShotDeps } from './kube-config';
import type { TunnelSpec } from './supervisor';
import type { CloudToolLaunch } from './tools';

// Kubernetes port-forward (WP 5.19 §3.3) through the user's own kubectl. Every start passes `:<remotePort>`, so kubectl
// picks a free inner port and its ready line reports it; it binds 127.0.0.1 only. A lost pod (`lost connection to
// pod`) is a drop: the next socket starts a new port-forward, which for a service picks a live pod again. One stream
// failing (`an error occurred forwarding … connection refused`, a reset, a broken pipe) only ends that socket, and
// stays in the log (Review of #503, M1). The kubeconfig's `exec` plugins run as they would in a terminal (Q9).

export type KubeTunnelConfig = Extract<TunnelConfig, { kind: 'kubernetes' }>;

export interface KubeTunnelContext {
  launch: CloudToolLaunch;
  /** The granted kubeconfig's real path, or null for the default. */
  kubeconfig: string | null;
  connectionId: string;
  /** The core's environment; default `process.env`. */
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

const READY = /^Forwarding from 127\.0\.0\.1:(\d+) -> (\d+)$/;
const DROPPED = /lost connection to pod/;

/** The supervisor's spec for a port-forward to the config's pod or service. */
export function kubeTunnelSpec(config: KubeTunnelConfig, ctx: KubeTunnelContext): TunnelSpec {
  const platform = ctx.platform ?? process.platform;
  return {
    connectionId: ctx.connectionId,
    provider: 'kubernetes',
    launch: ctx.launch,
    innerPort: () => Promise.resolve(null),
    argsFor: () => [
      'port-forward',
      ...(ctx.kubeconfig === null ? [] : [`--kubeconfig=${ctx.kubeconfig}`]),
      ...(config.context === null ? [] : [`--context=${config.context}`]),
      `--namespace=${config.namespace}`,
      '--address=127.0.0.1',
      '--pod-running-timeout=30s',
      `${config.resource.kind}/${config.resource.name}`,
      `:${config.remotePort}`,
    ],
    env: kubectlEnvironment({
      ...(ctx.env ? { env: ctx.env } : {}),
      platform,
      ...(ctx.home ? { home: ctx.home } : {}),
    }),
    cwd: toolCwd(ctx.launch, platform),
    secrets: [],
    ready: (line) => {
      const match = READY.exec(line.trim());
      const port = Number(match?.[1]);
      return match && port >= 1 && port <= 65535 && Number(match[2]) === config.remotePort ? port : null;
    },
    dropped: (line) => DROPPED.test(line),
    innerHost: () => Promise.resolve('127.0.0.1'),
    label: `kubectl port-forward ${config.resource.kind}/${config.resource.name} in ${config.namespace}${config.context === null ? '' : ` (${config.context})`}`,
    failureContext: { namespace: config.namespace },
  };
}

/**
 * The cluster's API server for the ledger (`clusters[].cluster.server`: port 443 by default, an `http://` one port 80
 * and plain `tcp`), from
 * `kubectl config view --minify`; null when it names none. The hosts kubectl is expected to reach, not observed.
 */
export async function kubeServer(
  launch: CloudToolLaunch,
  kubeconfig: string | null,
  context: string | null,
  deps: KubeOneShotDeps,
): Promise<HostRule | null> {
  const view = await kubeConfigView(launch, { kubeconfig, context, minify: true }, deps);
  const server = view.clusters?.[0]?.cluster?.server;
  if (!server) return null;
  try {
    const url = new URL(server);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const plain = url.protocol === 'http:';
    return {
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port === '' ? (plain ? 80 : 443) : Number(url.port),
      protocol: plain ? 'tcp' : 'https',
    };
  } catch {
    return null;
  }
}

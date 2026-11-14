import type { AuthConfig } from '@suite/contracts';

import type { HostRule } from '#core/egress/owners';
import { freeLoopbackPort } from './aws-ssm';
import { cloudToolEnvironment, toolCwd } from './env';
import type { TunnelSpec } from './supervisor';
import type { CloudToolLaunch } from './tools';

// Google Cloud SQL IAM sign-in (B10, 2.75.0): the user's own Cloud SQL Auth Proxy, version 2, as a cloud tunnel. Each
// start asks for a free inner port on 127.0.0.1 and runs `cloud-sql-proxy --auto-iam-authn` for the instance, through
// its public IP, its private IP or Private Service Connect. The proxy reaches the instance over mTLS, checks its
// identity, and signs in as the connection's user with the user's Application Default Credentials, so no token ever
// passes through the core, and the connection to it is plain on loopback (TLS mode `disable`, `authTlsByProxy`). The
// instance is one positional argument: it passed CLOUD_SQL_INSTANCE_PATTERN, which never starts with `-`.

export type CloudSqlAuth = Extract<AuthConfig, { kind: 'gcpCloudSqlIam' }>;

/** The tunnel a Cloud SQL sign-in runs: never one a connection sets, always the one its sign-in names. */
export interface CloudSqlProxyTunnel {
  kind: 'cloudSqlProxy';
  instance: string;
  ipType: CloudSqlAuth['ipType'];
}

/** The proxy tunnel a connection's sign-in runs, or null for any other sign-in. */
export const cloudSqlTunnelOf = (auth: AuthConfig | null | undefined): CloudSqlProxyTunnel | null =>
  auth?.kind === 'gcpCloudSqlIam'
    ? { kind: 'cloudSqlProxy', instance: auth.instance, ipType: auth.ipType }
    : null;

export interface CloudSqlProxyContext {
  launch: CloudToolLaunch;
  connectionId: string;
  /** The core's environment; default `process.env`. */
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

/** `[project:region:instance] Listening on 127.0.0.1:<port>`, the proxy's line once its listener is up. */
const LISTENING = /\bListening on 127\.0\.0\.1:(\d{1,5})\b/;
const IP_FLAGS: Readonly<Record<CloudSqlAuth['ipType'], string[]>> = {
  public: [],
  private: ['--private-ip'],
  psc: ['--psc'],
};

/** The supervisor's spec for the proxy to the tunnel's instance. */
export function cloudSqlProxySpec(tunnel: CloudSqlProxyTunnel, ctx: CloudSqlProxyContext): TunnelSpec {
  const platform = ctx.platform ?? process.platform;
  /** The inner port this start asked the proxy for: the ready line must name exactly it. */
  let asked: number | null = null;
  return {
    connectionId: ctx.connectionId,
    provider: 'cloudSqlProxy',
    launch: ctx.launch,
    innerPort: freeLoopbackPort,
    argsFor: (innerPort) => {
      asked = innerPort ?? null;
      return [
        '--address=127.0.0.1',
        `--port=${innerPort ?? 0}`,
        '--auto-iam-authn',
        ...IP_FLAGS[tunnel.ipType],
        tunnel.instance,
      ];
    },
    env: cloudToolEnvironment('cloudSqlProxy', {
      ...(ctx.env ? { env: ctx.env } : {}),
      platform,
      ...(ctx.home ? { home: ctx.home } : {}),
    }),
    cwd: toolCwd(ctx.launch, platform),
    secrets: [],
    ready: (line) => {
      const match = LISTENING.exec(line);
      return match && asked !== null && match[1] === String(asked) ? asked : null;
    },
    innerHost: () => Promise.resolve('127.0.0.1'),
    label: `Cloud SQL Auth Proxy to ${tunnel.instance}`,
  };
}

/**
 * The hosts the proxy is expected to reach, for the ledger: the Cloud SQL Admin API and Google's token endpoint. The
 * instance's own address isn't known here: the proxy looks it up through the API.
 */
export const cloudSqlHosts = (): HostRule[] =>
  ['sqladmin.googleapis.com', 'oauth2.googleapis.com'].map((host) => ({
    host,
    port: 443,
    protocol: 'https' as const,
  }));

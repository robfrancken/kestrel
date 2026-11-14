import {
  CLOUD_TOOLS,
  type AuthConfig,
  type CloudTool,
  type ConnectionConfig,
  type DriverInfo,
  type SslConfig,
  type TunnelConfig,
} from '@suite/contracts';

import type { FormDraft } from '../stores/draft';

// What the connection form offers for cloud tunnels and cloud sign-in (WP 5.19 plan §3.1.4, §3.10), and the blank
// values it starts each one with. The core checks the same rules again (`cloudProblems`) at save, test and open.

export type TunnelKind = TunnelConfig['kind'];
export type SignInKind = AuthConfig['kind'];
export type AwsCredentials = { accessKeyId: string | null; profile: string | null; region: string | null };
/** The draft fields that hold AWS credentials: an SSM tunnel's or AWS IAM sign-in's. */
export type AwsOwner = 'tunnel' | 'auth';

export const TUNNEL_KINDS: readonly TunnelKind[] = ['awsSsm', 'kubernetes'];

/** The engines each sign-in signs in to (the core's IAM_ENGINES and ENTRA_ENGINES). */
const SIGN_IN_ENGINES: Record<
  Exclude<SignInKind, 'gcpCloudSqlIam' | 'awsRedshiftIam'>,
  ReadonlySet<string>
> = {
  awsRdsIam: new Set(['postgres', 'mysql', 'mariadb']),
  azureEntra: new Set(['postgres', 'mysql']),
};

/**
 * Engines that a tunnel reaches over plain HTTP, whose server port behind it is the HTTP one (the ClickHouse brief,
 * item 5: its driver sends plain HTTP to a tunnel's local end, never HTTPS).
 */
const HTTP_THROUGH_TUNNEL: Readonly<Record<string, number>> = { clickhouse: 8123 };

/** The server's HTTP port to forward to for this engine, or null when the engine's own port is right. */
export const httpPortThroughTunnel = (engine: string): number | null => HTTP_THROUGH_TUNNEL[engine] ?? null;

/** A tunnel needs a host to reach: not for SQLite, DuckDB or a file-based libSQL connection. */
export const tunnelAllowed = (draft: FormDraft, driver: DriverInfo | null): boolean =>
  driver !== null && driver.defaultPort !== null && draft.file === null;

/** The sign-in kinds this engine may use, after the password. */
export const signInKinds = (engine: string): SignInKind[] =>
  (Object.keys(SIGN_IN_ENGINES) as (keyof typeof SIGN_IN_ENGINES)[]).filter((kind) =>
    SIGN_IN_ENGINES[kind].has(engine),
  );

/** The cloud tools the draft's tunnel and sign-in run, in CLOUD_TOOLS order. */
export function toolsFor(draft: Pick<FormDraft, 'tunnel' | 'auth'>): CloudTool[] {
  const needed = new Set<CloudTool>();
  if (draft.tunnel?.kind === 'awsSsm') needed.add('aws').add('sessionManagerPlugin');
  if (draft.tunnel?.kind === 'kubernetes') needed.add('kubectl');
  if (draft.auth?.kind === 'awsRdsIam') needed.add('aws');
  // A client secret signs in through the core's own HTTPS call; `default` runs `az`.
  if (draft.auth?.kind === 'azureEntra' && draft.auth.method === 'default') needed.add('az');
  return CLOUD_TOOLS.filter((tool) => needed.has(tool));
}

/** Whether the draft's tunnel and sign-in use the connection's one `cloudSecret`. */
export function usesCloudSecret(
  draft: Pick<FormDraft, 'tunnel' | 'auth'>,
  keyChosen: Record<AwsOwner, boolean>,
): boolean {
  if (draft.tunnel?.kind === 'awsSsm' && keyChosen.tunnel) return true;
  if (draft.auth?.kind === 'awsRdsIam' && keyChosen.auth) return true;
  return draft.auth?.kind === 'azureEntra' && draft.auth.method === 'clientSecret';
}

/** Whether an SSM tunnel and AWS IAM sign-in are both chosen, so they share one set of AWS credentials. */
export const sharesAws = (draft: Pick<FormDraft, 'tunnel' | 'auth'>): boolean =>
  draft.tunnel?.kind === 'awsSsm' && draft.auth?.kind === 'awsRdsIam';

/** A new tunnel of this kind. An SSM tunnel's remote end starts as Host and Port. */
export function blankTunnel(kind: TunnelKind, draft: FormDraft, driver: DriverInfo | null): TunnelConfig {
  const port = draft.port ?? driver?.defaultPort ?? 1;
  if (kind === 'awsSsm')
    return {
      kind,
      target: '',
      remoteHost: draft.host ?? '',
      remotePort: port,
      accessKeyId: null,
      profile: null,
      region: null,
    };
  return {
    kind,
    kubeconfig: null,
    context: null,
    namespace: 'default',
    resource: { kind: 'service', name: '' },
    remotePort: port,
  };
}

/** A new sign-in of this kind. AWS IAM starts with an SSM tunnel's credentials, which it shares. */
export function blankAuth(
  kind: Exclude<SignInKind, 'gcpCloudSqlIam' | 'awsRedshiftIam'>,
  draft: FormDraft,
): AuthConfig {
  if (kind === 'azureEntra') return { kind, tenantId: null, clientId: null, method: 'default' };
  const tunnel = draft.tunnel?.kind === 'awsSsm' ? draft.tunnel : null;
  return {
    kind,
    accessKeyId: tunnel?.accessKeyId ?? null,
    profile: tunnel?.profile ?? null,
    region: tunnel?.region ?? null,
  };
}

const TLS_STRENGTH: SslConfig['mode'][] = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'];

/**
 * The TLS mode a sign-in needs instead of `mode`, or null when `mode` will do: a token is a password, so never
 * `disable` or `prefer`'s plain fallback, and Azure Entra ID needs `verify-full` (`cloudConflict`'s `authNeedsTls`).
 */
export function tlsForSignIn(kind: SignInKind, mode: SslConfig['mode']): SslConfig['mode'] | null {
  const needed: SslConfig['mode'] = kind === 'azureEntra' ? 'verify-full' : 'require';
  return TLS_STRENGTH.indexOf(mode) < TLS_STRENGTH.indexOf(needed) ? needed : null;
}

/**
 * The saved connection's cloud tunnel and sign-in, copied into the form's draft. The draft store builds the draft from
 * the v1 fields only, and saving replaces the stored connection, so without this an edit would drop both.
 */
export function withCloudFields(draft: FormDraft, config: ConnectionConfig | null): void {
  draft.tunnel = config?.tunnel ? structuredClone(config.tunnel) : (draft.tunnel ?? null);
  draft.auth = config?.auth ? structuredClone(config.auth) : (draft.auth ?? null);
}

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
/** A sign-in through the user's AWS CLI: RDS IAM, or Redshift IAM (B10, 2.75.0). */
export type AwsAuth = Extract<AuthConfig, { kind: 'awsRdsIam' | 'awsRedshiftIam' }>;

/** The sign-in, when it signs in through the AWS CLI, or null. */
export const awsAuth = (auth: AuthConfig | null | undefined): AwsAuth | null =>
  auth?.kind === 'awsRdsIam' || auth?.kind === 'awsRedshiftIam' ? auth : null;

export const TUNNEL_KINDS: readonly TunnelKind[] = ['awsSsm', 'kubernetes'];

/** The engines each sign-in signs in to (the core's IAM_ENGINES, ENTRA_ENGINES, CLOUD_SQL_ENGINES, REDSHIFT_ENGINES). */
const SIGN_IN_ENGINES: Record<SignInKind, ReadonlySet<string>> = {
  awsRdsIam: new Set(['postgres', 'mysql', 'mariadb']),
  awsRedshiftIam: new Set(['redshift']),
  azureEntra: new Set(['postgres', 'mysql']),
  gcpCloudSqlIam: new Set(['postgres', 'mysql']),
};

/**
 * The engine's fields a sign-in fills itself, beyond the password, which every sign-in replaces: Cloud SQL's proxy is
 * the host and port, and Redshift names the user (B10, 2.75.0). The form hides them and doesn't require them.
 */
export function fieldsBySignIn(auth: AuthConfig | null | undefined): ReadonlySet<string> {
  if (auth?.kind === 'gcpCloudSqlIam') return new Set(['host', 'port']);
  if (auth?.kind === 'awsRedshiftIam') return new Set(['user']);
  return new Set();
}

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

/** Engines that are a cloud's own, whose sign-in is the cloud's: Amazon Redshift. */
const CLOUD_ENGINES: ReadonlySet<string> = new Set(SIGN_IN_ENGINES.awsRedshiftIam);
/** Hosts that plainly belong to a cloud a sign-in serves: AWS (RDS, Aurora, Redshift), Azure and Google Cloud SQL. */
const CLOUD_HOST = /\.(amazonaws\.com|database\.azure\.com|database\.windows\.net|sql\.goog)$/i;

/**
 * Whether the form shows "Sign in with" with the fields instead of under "More" (board NebAdd, adjusted): when the
 * connection came with a sign-in other than the password (`chosen`), the engine is a cloud's own, or the host is plainly
 * a cloud's. Otherwise the password is the obvious way in and the choice stays folded.
 */
export const signInUpFront = (engine: string, host: string | null, chosen: boolean): boolean =>
  signInKinds(engine).length > 0 &&
  (chosen || CLOUD_ENGINES.has(engine) || CLOUD_HOST.test(host?.trim() ?? ''));

/** The cloud tools the draft's tunnel and sign-in run, in CLOUD_TOOLS order. */
export function toolsFor(draft: Pick<FormDraft, 'tunnel' | 'auth'>): CloudTool[] {
  const needed = new Set<CloudTool>();
  if (draft.tunnel?.kind === 'awsSsm') needed.add('aws').add('sessionManagerPlugin');
  if (draft.tunnel?.kind === 'kubernetes') needed.add('kubectl');
  if (awsAuth(draft.auth)) needed.add('aws');
  if (draft.auth?.kind === 'gcpCloudSqlIam') needed.add('cloudSqlProxy');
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
  if (awsAuth(draft.auth) && keyChosen.auth) return true;
  return draft.auth?.kind === 'azureEntra' && draft.auth.method === 'clientSecret';
}

/** Whether an SSM tunnel and AWS IAM sign-in are both chosen, so they share one set of AWS credentials. */
export const sharesAws = (draft: Pick<FormDraft, 'tunnel' | 'auth'>): boolean =>
  draft.tunnel?.kind === 'awsSsm' && awsAuth(draft.auth) !== null;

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
export function blankAuth(kind: SignInKind, draft: FormDraft): AuthConfig {
  if (kind === 'azureEntra') return { kind, tenantId: null, clientId: null, method: 'default' };
  if (kind === 'gcpCloudSqlIam') return { kind, instance: '', ipType: 'public' };
  const tunnel = draft.tunnel?.kind === 'awsSsm' ? draft.tunnel : null;
  const credentials = {
    accessKeyId: tunnel?.accessKeyId ?? null,
    profile: tunnel?.profile ?? null,
    region: tunnel?.region ?? null,
  };
  return kind === 'awsRedshiftIam'
    ? { kind, target: { kind: 'cluster', clusterId: '' }, ...credentials }
    : { kind, ...credentials };
}

const TLS_STRENGTH: SslConfig['mode'][] = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'];

/**
 * The TLS mode a sign-in needs instead of `mode`, or null when `mode` will do: a token is a password, so never
 * `disable` or `prefer`'s plain fallback, and Azure Entra ID needs `verify-full` (`cloudConflict`'s `authNeedsTls`).
 * Cloud SQL's proxy encrypts the way to the instance and speaks plain on loopback, so it needs `disable`
 * (`authTlsByProxy`).
 */
export function tlsForSignIn(kind: SignInKind, mode: SslConfig['mode']): SslConfig['mode'] | null {
  if (kind === 'gcpCloudSqlIam') return mode === 'disable' ? null : 'disable';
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

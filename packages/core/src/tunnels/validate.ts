import { isIP } from 'node:net';

import {
  CLOUD_SQL_INSTANCE_PATTERN,
  REDSHIFT_CLUSTER_PATTERN,
  REDSHIFT_WORKGROUP_PATTERN,
  suiteError,
  type CloudFieldProblem,
  type ConnectionDraft,
} from '@suite/contracts';

import { isAbsoluteProgram } from '#core/util/which';

// WP 5.19 plan §3.1.4: the cloud fields that reach a cloud tool's argv, each checked against its rule. A value could
// otherwise become an option (`--endpoint-url=…`), a file (the AWS CLI reads `file://` and `fileb://` values) or a
// command. `connections.save`, `.test` and the open of a stored row run it after `cloudConflict`, since rows saved
// since 2.14.0 never passed it. Even a value that passes still goes into argv as one `--name=value` element.

export type CloudDraft = Pick<
  ConnectionDraft,
  'engine' | 'host' | 'user' | 'database' | 'file' | 'tunnel' | 'auth' | 'ssl'
>;

type Reason = CloudFieldProblem['reason'];

const SSM_TARGET = /^(i-[0-9a-f]{8,17}|mi-[0-9a-f]{17}|ecs:[A-Za-z0-9_.-]{1,240})$/;
const HOST_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const PROFILE = /^[A-Za-z0-9_+=,.@][A-Za-z0-9_+=,.@-]{0,127}$/;
export const REGION = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;
const ACCESS_KEY_ID = /^[A-Z0-9]{16,128}$/;
const DNS_LABEL = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const DNS_SUBDOMAIN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;
// eslint-disable-next-line no-control-regex -- control characters are what this refuses
const CONTROL = /[\u0000-\u001f\u007f]/;
/** A leading `-` reads as an option; a file or URL prefix makes the AWS CLI read a file or fetch a URL. */
const OPTION_LIKE = /^(-|(file|fileb|https?):\/\/)/i;

/** Engines with no host to tunnel to; libSQL has none when it opens a file (review of #490, L3). */
const HOSTLESS = new Set(['sqlite', 'duckdb']);
const hostless = (draft: Pick<CloudDraft, 'engine' | 'file'>): boolean =>
  HOSTLESS.has(draft.engine) || (draft.engine === 'libsql' && draft.file !== null);
const IAM_ENGINES = new Set(['postgres', 'mysql', 'mariadb']);
const ENTRA_ENGINES = new Set(['postgres', 'mysql']);
/** B10: Cloud SQL IAM signs in to its Postgres and MySQL instances; Redshift IAM to Redshift. */
const CLOUD_SQL_ENGINES = new Set(['postgres', 'mysql']);
const REDSHIFT_ENGINES = new Set(['redshift']);

const isHost = (value: string): boolean => HOST_NAME.test(value) || isIP(value) !== 0;

/** A value's problem: option-like first, then a control character, then its own rule. */
function problemOf(value: string, rule: (value: string) => boolean): Reason | null {
  if (OPTION_LIKE.test(value)) return 'optionLike';
  if (CONTROL.test(value)) return 'format';
  return rule(value) ? null : 'format';
}

const matches = (pattern: RegExp) => (value: string) => pattern.test(value);

/** The profile names that pass the profile rule, in order: `connections.cloud.awsProfiles` lists only those. */
export const filterAwsProfiles = (names: readonly string[]): string[] =>
  names.filter((name) => problemOf(name, matches(PROFILE)) === null);

/** Each problem with the cloud tunnel and cloud sign-in, by §3.1.4's table; empty when there's none. */
export function cloudProblems(
  draft: CloudDraft,
  platform: NodeJS.Platform = process.platform,
): CloudFieldProblem[] {
  const problems: CloudFieldProblem[] = [];
  const add = (field: string, reason: Reason | null): void => {
    if (reason) problems.push({ field, reason });
  };
  const check = (field: string, value: string | null, rule: (value: string) => boolean): void => {
    if (value !== null) add(field, problemOf(value, rule));
  };
  /** AWS credentials: a key and its `cloudSecret`, or a profile, never both. */
  const credentials = (prefix: string, aws: { accessKeyId: string | null; profile: string | null }) => {
    check(`${prefix}.accessKeyId`, aws.accessKeyId, matches(ACCESS_KEY_ID));
    check(`${prefix}.profile`, aws.profile, matches(PROFILE));
    if (
      aws.accessKeyId !== null &&
      aws.profile !== null &&
      !problems.some((p) => p.field === `${prefix}.profile`)
    )
      add(`${prefix}.profile`, 'format');
  };

  const { tunnel, auth } = draft;
  if (tunnel) {
    if (hostless(draft)) add('tunnel', 'engine');
    if (tunnel.kind === 'awsSsm') {
      check('tunnel.target', tunnel.target, matches(SSM_TARGET));
      check('tunnel.remoteHost', tunnel.remoteHost, isHost);
      credentials('tunnel', tunnel);
      check('tunnel.region', tunnel.region, matches(REGION));
    } else {
      check('tunnel.kubeconfig', tunnel.kubeconfig, (v) => isAbsoluteProgram(v, platform));
      check('tunnel.context', tunnel.context, (v) => v.length <= 253);
      check('tunnel.namespace', tunnel.namespace, matches(DNS_LABEL));
      check('tunnel.resource.name', tunnel.resource.name, (v) => v.length <= 253 && DNS_SUBDOMAIN.test(v));
    }
  }

  if (auth?.kind === 'awsRdsIam') {
    if (!IAM_ENGINES.has(draft.engine)) add('auth', 'engine');
    // The token is signed for this host and user through the AWS CLI's argv.
    if (draft.host === null || draft.host === '') add('host', 'missing');
    else check('host', draft.host, isHost);
    if (!draft.user) add('user', 'missing');
    else check('user', draft.user, () => true);
    credentials('auth', auth);
    check('auth.region', auth.region, matches(REGION));
  } else if (auth?.kind === 'azureEntra') {
    if (!ENTRA_ENGINES.has(draft.engine)) add('auth', 'engine');
    if (!draft.user) add('user', 'missing');
  } else if (auth?.kind === 'gcpCloudSqlIam') {
    // The instance is the proxy's one positional argument; the user is the IAM identity it signs in as.
    if (!CLOUD_SQL_ENGINES.has(draft.engine)) add('auth', 'engine');
    check('auth.instance', auth.instance, matches(CLOUD_SQL_INSTANCE_PATTERN));
    if (!draft.user) add('user', 'missing');
  } else if (auth?.kind === 'awsRedshiftIam') {
    // The cluster or workgroup and the database go into the AWS CLI's argv; Redshift names the user itself.
    if (!REDSHIFT_ENGINES.has(draft.engine)) add('auth', 'engine');
    if (auth.target.kind === 'cluster')
      check('auth.target.clusterId', auth.target.clusterId, matches(REDSHIFT_CLUSTER_PATTERN));
    else check('auth.target.workgroup', auth.target.workgroup, matches(REDSHIFT_WORKGROUP_PATTERN));
    check('database', draft.database || null, (v) => v.length <= 127);
    credentials('auth', auth);
    check('auth.region', auth.region, matches(REGION));
  }
  return problems;
}

/**
 * The Kubernetes pickers' parameters, by the tunnel fields' rules (review of #490, L5): `kubeconfig` absolute, `context`
 * no control character or leading `-`, `namespace` a DNS-1123 label. Each problem names the parameter.
 */
export function pickerProblems(
  params: { kubeconfig: string | null; context?: string | null; namespace?: string },
  platform: NodeJS.Platform = process.platform,
): CloudFieldProblem[] {
  const problems: CloudFieldProblem[] = [];
  const check = (field: string, value: string | null | undefined, rule: (value: string) => boolean): void => {
    const reason = value === null || value === undefined ? null : problemOf(value, rule);
    if (reason) problems.push({ field, reason });
  };
  check('kubeconfig', params.kubeconfig, (v) => isAbsoluteProgram(v, platform));
  check('context', params.context, (v) => v.length <= 253);
  check('namespace', params.namespace, matches(DNS_LABEL));
  return problems;
}

/** Throws INVALID_INPUT with `data: { reason: 'cloudField', problems }` when there are any. */
function refuse(problems: CloudFieldProblem[]): void {
  const first = problems[0];
  if (first)
    throw suiteError('INVALID_INPUT', `${first.field} isn't valid`, {
      data: { reason: 'cloudField', problems },
    });
}

/** Refuses a draft whose cloud fields `cloudProblems` finds a problem with. */
export function refuseCloudProblems(draft: CloudDraft, platform: NodeJS.Platform = process.platform): void {
  refuse(cloudProblems(draft, platform));
}

/** Refuses picker parameters that would read as an option or a file, before anything runs (Review of #490, L5). */
export function refusePickerProblems(
  params: Parameters<typeof pickerProblems>[0],
  platform: NodeJS.Platform = process.platform,
): void {
  refuse(pickerProblems(params, platform));
}

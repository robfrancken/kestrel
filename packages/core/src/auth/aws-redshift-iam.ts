import { isSuiteError, suiteError, type ConnectionConfig } from '@suite/contracts';

import { seal, type Sealed } from '#core/runtime/sealed';
import { cloudToolFailed } from '#core/tunnels/errors';
import { cloudToolOnce, ONE_SHOT_OUTPUT_CAP, type CloudOneShotDeps } from '#core/tunnels/one-shot';
import type { CloudToolLaunch } from '#core/tunnels/tools';
import { refuseCloudProblems } from '#core/tunnels/validate';
import { clampExpiry } from './expiry';
import type { MintContext, MintedToken, TokenMinter } from './tokens';

// Amazon Redshift IAM sign-in (B10, 2.75.0): temporary credentials from the user's own `aws`, a provisioned cluster's
// through `aws redshift get-cluster-credentials-with-iam`, a Serverless workgroup's through
// `aws redshift-serverless get-credentials`. Both answer, as JSON, with the database user the identity signs in as
// (`IAM:alice`, `IAMR:role`), its password and when it expires: the user replaces the connection's, and the password
// leaves only sealed. One `--name=value` per value; the connection's fields pass `cloudProblems` first. An answer that
// isn't that shape is `badOutput`, never quoted.

const TIMEOUT_MS = 60_000;
/** Redshift's database user for an IAM identity: `IAM:<user>` or `IAMR:<role>`. */
const DB_USER = /^IAMR?:[A-Za-z0-9_.@+=,-]{1,127}$/;
// eslint-disable-next-line no-control-regex -- control characters are what it refuses
const CONTROL = /[\u0000-\u001f\u007f]/;

export interface RedshiftIamDeps {
  /** `aws`, found and approved on the asking window (`ensureCloudTool`). */
  aws(ctx: MintContext): Promise<CloudToolLaunch>;
  /** The connection's `cloudSecret`: a typed access key's secret. */
  secret(config: ConnectionConfig): Promise<string | null>;
  /** `aws`'s run: its environment, home and runner. */
  oneShot?: Omit<CloudOneShotDeps, 'signal'>;
  now?: () => number;
}

const badOutput = () =>
  suiteError('TOOL_FAILED', "aws's answer wasn't Redshift sign-in credentials", {
    data: { phase: 'token', tool: 'aws', reason: 'badOutput' },
  });

/** The user, password and expiry from either command's JSON (a cluster's PascalCase, Serverless' camelCase). */
function credentialsOf(stdout: string): { user: string; password: string; expiresAt: number | null } {
  let answer: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw badOutput();
    answer = parsed as Record<string, unknown>;
  } catch {
    throw badOutput();
  }
  const field = (...names: string[]): unknown =>
    names.map((name) => answer[name]).find((v) => v !== undefined);
  const user = field('DbUser', 'dbUser');
  const password = field('DbPassword', 'dbPassword');
  const expiration = field('Expiration', 'expiration');
  if (
    typeof user !== 'string' ||
    !DB_USER.test(user) ||
    typeof password !== 'string' ||
    password === '' ||
    password.length > 4096 ||
    CONTROL.test(password)
  )
    throw badOutput();
  const expiresAt = typeof expiration === 'string' ? Date.parse(expiration) : Number.NaN;
  return { user, password, expiresAt: Number.isFinite(expiresAt) ? expiresAt : null };
}

/** The minter for `awsRedshiftIam` connections. */
export function redshiftIamMinter(deps: RedshiftIamDeps): TokenMinter {
  return async (config, ctx): Promise<MintedToken> => {
    const auth = config.auth;
    if (auth?.kind !== 'awsRedshiftIam') throw suiteError('INTERNAL', 'Not a Redshift IAM connection');
    refuseCloudProblems(config);
    const secret = auth.accessKeyId === null ? null : await deps.secret(config);
    if (auth.accessKeyId !== null && (secret === null || secret === ''))
      throw suiteError(
        'SECRET_UNAVAILABLE',
        'This connection’s AWS access key needs its secret, which isn’t saved',
        { hint: 'Enter the secret access key in the connection’s sign-in settings.' },
      );
    const aws = await deps.aws(ctx);
    const { target } = auth;
    const args = [
      ...(target.kind === 'cluster'
        ? ['redshift', 'get-cluster-credentials-with-iam', `--cluster-identifier=${target.clusterId}`]
        : ['redshift-serverless', 'get-credentials', `--workgroup-name=${target.workgroup}`]),
      ...(config.database ? [`--db-name=${config.database}`] : []),
      '--output=json',
      ...(auth.profile === null || auth.accessKeyId !== null ? [] : [`--profile=${auth.profile}`]),
      ...(auth.region === null ? [] : [`--region=${auth.region}`]),
    ];
    let stdout: string;
    try {
      stdout = await cloudToolOnce(
        aws,
        args,
        { ...deps.oneShot, signal: ctx.signal },
        {
          phase: 'token',
          timeoutMs: TIMEOUT_MS,
          keys:
            auth.accessKeyId === null || secret === null
              ? null
              : { accessKeyId: auth.accessKeyId, secretAccessKey: secret },
        },
      );
    } catch (error) {
      if (!isSuiteError(error) || error.code !== 'TOOL_FAILED') throw error;
      const data = error.data as { exitCode?: number | null; reason?: string } | undefined;
      if (data?.reason === 'outputCap')
        throw suiteError('TOOL_FAILED', `aws printed more than ${ONE_SHOT_OUTPUT_CAP / 1024 / 1024} MiB`, {
          data: { phase: 'token', tool: 'aws', reason: 'badOutput' },
        });
      const failure = cloudToolFailed('aws', 'token', error.detail ?? '', data?.exitCode ?? null, {
        profile: auth.accessKeyId === null ? auth.profile : null,
      });
      throw suiteError(failure.code, failure.message, { ...failure });
    }
    const { user, password, expiresAt } = credentialsOf(stdout);
    const now = (deps.now ?? Date.now)();
    return { value: seal(password) as Sealed, expiresAt: clampExpiry(expiresAt, now), user };
  };
}

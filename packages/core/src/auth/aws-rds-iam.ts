import { isSuiteError, suiteError, type ConnectionConfig } from '@suite/contracts';

import { seal, type Sealed } from '#core/runtime/sealed';
import { cloudToolFailed } from '#core/tunnels/errors';
import { cloudToolOnce, ONE_SHOT_OUTPUT_CAP, type CloudOneShotDeps } from '#core/tunnels/one-shot';
import type { CloudToolLaunch } from '#core/tunnels/tools';
import { refuseCloudProblems } from '#core/tunnels/validate';
import { clampExpiry } from './expiry';
import type { MintContext, TokenMinter } from './tokens';

// AWS RDS IAM sign-in (WP 5.19 §3.5, PR 5): `aws rds generate-db-auth-token`, run by the user's own `aws`, which signs
// the token locally with the profile's (or a typed key's) credentials. One `--name=value` per value; the connection's
// fields pass `cloudProblems` first, so a user can't read as a file or a URL to the CLI. The answer must be one
// presigned-URL line, else `badOutput`, never quoted. The token leaves only sealed.

const TIMEOUT_MS = 60_000;
const TOKEN = /^[A-Za-z0-9.-]+:\d{1,5}\/\?\S+$/;
const AMZ_DATE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

export interface RdsIamDeps {
  /** `aws`, found and approved on the asking window (`ensureCloudTool`). */
  aws(ctx: MintContext): Promise<CloudToolLaunch>;
  /** The connection's `cloudSecret`: a typed access key's secret. */
  secret(config: ConnectionConfig): Promise<string | null>;
  /** The engine's default port, for a connection that names none. */
  defaultPort(engine: string): number | null;
  /** `aws`'s run: its environment, home and runner. */
  oneShot?: Omit<CloudOneShotDeps, 'signal'>;
  now?: () => number;
}

const badOutput = () =>
  suiteError('TOOL_FAILED', "aws's answer wasn't an RDS sign-in token", {
    data: { phase: 'token', tool: 'aws', reason: 'badOutput' },
  });

/** The token's own expiry, X-Amz-Date plus X-Amz-Expires seconds; null when either is missing or malformed. */
function expiryOf(token: string): number | null {
  const query = new URLSearchParams(token.slice(token.indexOf('?') + 1));
  const date = AMZ_DATE.exec(query.get('X-Amz-Date') ?? '');
  const seconds = /^\d{1,6}$/.test(query.get('X-Amz-Expires') ?? '')
    ? Number(query.get('X-Amz-Expires'))
    : null;
  if (!date || seconds === null) return null;
  const [, y, mo, d, h, mi, s] = date.map(Number) as [number, number, number, number, number, number, number];
  return Date.UTC(y, mo - 1, d, h, mi, s) + seconds * 1000;
}

/** The minter for `awsRdsIam` connections. */
export function rdsIamMinter(deps: RdsIamDeps): TokenMinter {
  return async (config, ctx): Promise<{ value: Sealed; expiresAt: number }> => {
    const auth = config.auth;
    if (auth?.kind !== 'awsRdsIam') throw suiteError('INTERNAL', 'Not an RDS IAM connection');
    refuseCloudProblems(config);
    const port = config.port ?? deps.defaultPort(config.engine);
    if (!config.host || !config.user || port === null)
      throw suiteError('INVALID_INPUT', 'RDS IAM sign-in needs the host, the port and the user');
    const secret = auth.accessKeyId === null ? null : await deps.secret(config);
    if (auth.accessKeyId !== null && (secret === null || secret === ''))
      throw suiteError(
        'SECRET_UNAVAILABLE',
        'This connection’s AWS access key needs its secret, which isn’t saved',
        {
          hint: 'Enter the secret access key in the connection’s sign-in settings.',
        },
      );
    const aws = await deps.aws(ctx);
    const args = [
      'rds',
      'generate-db-auth-token',
      `--hostname=${config.host}`,
      `--port=${port}`,
      `--username=${config.user}`,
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
    const token = stdout.replace(/\r?\n$/, '');
    if (!TOKEN.test(token) || !token.includes('Action=connect') || !token.includes('X-Amz-Signature='))
      throw badOutput();
    const now = (deps.now ?? Date.now)();
    return { value: seal(token) as Sealed, expiresAt: clampExpiry(expiryOf(token), now) };
  };
}

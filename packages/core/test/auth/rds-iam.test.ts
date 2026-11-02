import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionConfig } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { rdsIamMinter, type RdsIamDeps } from '#core/auth/aws-rds-iam';
import { unseal } from '#core/runtime/sealed';

// WP 5.19 §3.5: an RDS IAM token from the user's own `aws`, through the fake (plan §3.11). The argv is one
// `--name=value` per value; the expiry comes from the token's own X-Amz-Date and X-Amz-Expires; anything that isn't one
// token line is badOutput and never quoted.

const posix = process.platform !== 'win32';
const AWS = {
  tool: 'aws' as const,
  program: path.join(import.meta.dirname, '..', 'tunnels', 'fixtures', 'bin', 'aws'),
  prefixArgs: [],
  configured: false,
};
const CONFIG = {
  id: 'c1',
  engine: 'postgres',
  host: 'db.abc.eu-west-1.rds.amazonaws.com',
  port: null,
  user: 'iam_user',
  file: null,
  tunnel: null,
  ssl: { mode: 'verify-full' },
  auth: { kind: 'awsRdsIam', accessKeyId: null, profile: 'dev', region: 'eu-west-1' },
} as unknown as ConnectionConfig;
const ctx = () => ({ origin: null, signal: new AbortController().signal });

let temp = '';
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-rds-iam-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const deps = (env: Record<string, string> = {}, secret: string | null = null): RdsIamDeps => ({
  aws: () => Promise.resolve(AWS),
  secret: () => Promise.resolve(secret),
  defaultPort: (engine) => (engine === 'postgres' ? 5432 : 3306),
  oneShot: {
    env: {
      PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
      HOME: temp,
      FAKE_CLOUD_LOG: path.join(temp, 'log.jsonl'),
      ...env,
    },
    home: temp,
  },
});
const runs = () =>
  readFileSync(path.join(temp, 'log.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { argv: string[]; env: Record<string, string> });

describe.skipIf(!posix)('rdsIamMinter', () => {
  it("runs §3.5's argv, the default port filled in, and reads the expiry from the token", async () => {
    const before = Date.now();
    const token = await rdsIamMinter(deps({ FAKE_CLOUD_TTL: '600' }))(CONFIG, ctx());
    expect(runs()[0]?.argv).toEqual([
      'rds',
      'generate-db-auth-token',
      '--hostname=db.abc.eu-west-1.rds.amazonaws.com',
      '--port=5432',
      '--username=iam_user',
      '--profile=dev',
      '--region=eu-west-1',
    ]);
    const value = unseal(token.value) ?? '';
    expect(value).toMatch(/^db\.abc\.eu-west-1\.rds\.amazonaws\.com:5432\/\?.*X-Amz-Signature=/);
    // X-Amz-Date has whole seconds.
    expect(token.expiresAt).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000 + 600_000);
    expect(token.expiresAt).toBeLessThanOrEqual(Date.now() + 600_000);
    expect(JSON.stringify(token)).not.toContain('X-Amz');
  });

  it('puts a typed access key in the environment only, and refuses one without its secret', async () => {
    const keyed = {
      ...CONFIG,
      auth: { ...CONFIG.auth, accessKeyId: 'AKIAIOSFODNN7EXAMPLE', profile: null },
    } as ConnectionConfig;
    await rdsIamMinter(deps({}, 'typed-secret-value'))(keyed, ctx());
    const [run] = runs();
    expect(run?.argv.join(' ')).not.toContain('typed-secret-value');
    expect(run?.argv).not.toContainEqual(expect.stringMatching(/^--profile/));
    expect(run?.env).toMatchObject({
      AWS_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
      AWS_SECRET_ACCESS_KEY: 'typed-secret-value',
    });
    await expect(rdsIamMinter(deps())(keyed, ctx())).rejects.toMatchObject({ code: 'SECRET_UNAVAILABLE' });
  });

  it('takes 15 minutes when the token names no expiry, and clamps one past 24 hours', async () => {
    const shaped = (query: string) => `db.example.com:5432/?Action=connect&${query}&X-Amz-Signature=abc123`;
    const at = (query: string) => rdsIamMinter(deps({ FAKE_CLOUD_TOKEN: shaped(query) }))(CONFIG, ctx());
    const now = Date.now();
    for (const query of [
      'X-Amz-Date=garbage&X-Amz-Expires=900',
      'X-Amz-Date=20991231T000000Z&X-Amz-Expires=900',
    ]) {
      const { expiresAt } = await at(query);
      expect(expiresAt - now, query).toBeGreaterThanOrEqual(15 * 60_000 - 1000);
      expect(expiresAt - now, query).toBeLessThanOrEqual(15 * 60_000 + 5000);
    }
  });

  it('refuses two lines, or a line without X-Amz-Signature, as badOutput without quoting it', async () => {
    for (const odd of [
      'db.example.com:5432/?Action=connect&X-Amz-Signature=abc\nsecond-line-canary',
      'db.example.com:5432/?Action=connect&canary-no-signature=1',
      'not a token canary',
    ]) {
      const error = await rdsIamMinter(deps({ FAKE_CLOUD_TOKEN: odd }))(CONFIG, ctx()).catch(
        (e: unknown) => e,
      );
      expect(error, odd).toMatchObject({
        code: 'TOOL_FAILED',
        data: { phase: 'token', tool: 'aws', reason: 'badOutput' },
      });
      expect(JSON.stringify(error), odd).not.toContain('canary');
    }
  });

  it.each([
    ['signInExpired', /aws sso login --profile dev/],
    ['noCredentials', /aws configure/],
  ])('maps %s by §3.9, with its hint', async (reason, hint) => {
    const error = await rdsIamMinter(deps({ FAKE_CLOUD_FAIL: reason }))(CONFIG, ctx()).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: 'TOOL_FAILED', data: { phase: 'token', tool: 'aws', reason } });
    expect((error as { hint: string }).hint).toMatch(hint);
  });

  it('refuses a user the AWS CLI would read as a file or a URL before aws runs (approval change 3)', async () => {
    for (const user of ['file:///etc/passwd', 'fileb://x', 'https://evil', '-x'])
      await expect(
        rdsIamMinter(deps())({ ...CONFIG, user }, ctx()),
        user,
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(() => runs()).toThrow();
  });
});

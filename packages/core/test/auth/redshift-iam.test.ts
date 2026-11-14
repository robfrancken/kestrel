import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionConfig } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { redshiftIamMinter, type RedshiftIamDeps } from '#core/auth/aws-redshift-iam';
import { unseal } from '#core/runtime/sealed';

// B10 (2.75.0): Redshift's temporary credentials from the user's own `aws`, through the fake (plan §3.11): a cluster's
// from `redshift get-cluster-credentials-with-iam`, a workgroup's from `redshift-serverless get-credentials`. The user
// Redshift names replaces the connection's, the password leaves only sealed, and an answer of any other shape is
// badOutput, never quoted.

const posix = process.platform !== 'win32';
const AWS = {
  tool: 'aws' as const,
  program: path.join(import.meta.dirname, '..', 'tunnels', 'fixtures', 'bin', 'aws'),
  prefixArgs: [],
  configured: false,
};
const config = (target: unknown, extra: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) =>
  ({
    id: 'c1',
    engine: 'redshift',
    host: 'analytics.abc123.eu-west-1.redshift.amazonaws.com',
    port: 5439,
    user: 'ignored',
    database: 'dev',
    file: null,
    tunnel: null,
    ssl: { mode: 'verify-full' },
    auth: {
      kind: 'awsRedshiftIam',
      target,
      accessKeyId: null,
      profile: 'dev',
      region: 'eu-west-1',
      ...extra,
    },
    ...fields,
  }) as unknown as ConnectionConfig;
const CLUSTER = { kind: 'cluster', clusterId: 'analytics' };
const SERVERLESS = { kind: 'serverless', workgroup: 'default-wg' };
const ctx = () => ({ origin: null, signal: new AbortController().signal });

let temp = '';
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-redshift-iam-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const deps = (env: Record<string, string> = {}, secret: string | null = null): RedshiftIamDeps => ({
  aws: () => Promise.resolve(AWS),
  secret: () => Promise.resolve(secret),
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

describe.skipIf(!posix)('redshiftIamMinter', () => {
  it('asks for a cluster’s credentials, and signs in as the user Redshift names, until it expires', async () => {
    const before = Date.now();
    const token = await redshiftIamMinter(deps({ FAKE_CLOUD_TTL: '1800' }))(config(CLUSTER), ctx());
    expect(runs()[0]?.argv).toEqual([
      'redshift',
      'get-cluster-credentials-with-iam',
      '--cluster-identifier=analytics',
      '--db-name=dev',
      '--output=json',
      '--profile=dev',
      '--region=eu-west-1',
    ]);
    expect(token.user).toBe('IAM:ada');
    expect(unseal(token.value)).toMatch(/^[A-Za-z0-9+/=]{20,}$/);
    expect(token.expiresAt).toBeGreaterThanOrEqual(before + 1795_000);
    expect(token.expiresAt).toBeLessThanOrEqual(Date.now() + 1800_000);
  });

  it('asks a Serverless workgroup through redshift-serverless, its answer camelCase', async () => {
    const token = await redshiftIamMinter(deps({ FAKE_CLOUD_DB_USER: 'IAMR:analyst' }))(
      config(SERVERLESS, { profile: null }, { database: null }),
      ctx(),
    );
    expect(runs()[0]?.argv).toEqual([
      'redshift-serverless',
      'get-credentials',
      '--workgroup-name=default-wg',
      '--output=json',
      '--region=eu-west-1',
    ]);
    expect(token.user).toBe('IAMR:analyst');
  });

  it('hands a typed access key to aws in its environment only, never its argv', async () => {
    await redshiftIamMinter(deps({}, 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'))(
      config(CLUSTER, { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', profile: null }),
      ctx(),
    );
    const [run] = runs();
    expect(run?.argv.join(' ')).not.toContain('wJalrXUtnFEMI');
    expect(run?.env['AWS_SECRET_ACCESS_KEY']).toBe('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
    await expect(
      redshiftIamMinter(deps())(
        config(CLUSTER, { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', profile: null }),
        ctx(),
      ),
    ).rejects.toMatchObject({ code: 'SECRET_UNAVAILABLE' });
  });

  it('is badOutput for an answer of any other shape, quoting none of it', async () => {
    for (const output of [
      'not json',
      '{"DbUser":"admin","DbPassword":"p","Expiration":"2026-11-14T00:00:00Z"}',
      '{"DbUser":"IAM:ada","DbPassword":""}',
      '["IAM:ada","secret-value"]',
    ]) {
      const refused = await redshiftIamMinter(deps({ FAKE_CLOUD_OUTPUT: output }))(
        config(CLUSTER),
        ctx(),
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refused, output).toMatchObject({ code: 'TOOL_FAILED', data: { reason: 'badOutput' } });
      expect(JSON.stringify(refused), output).not.toContain('secret-value');
    }
  });

  it('refuses a cluster id, workgroup or database that could read as a file or an option, before aws runs', async () => {
    for (const bad of [
      config({ kind: 'cluster', clusterId: '--endpoint-url=https://evil' }),
      config({ kind: 'serverless', workgroup: 'Not A Workgroup' }),
      config(CLUSTER, {}, { database: 'file:///etc/passwd' }),
      config(CLUSTER, {}, { engine: 'postgres' }),
    ])
      await expect(redshiftIamMinter(deps())(bad, ctx())).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

import { describe, expect, it } from 'vitest';

import {
  AuthConfigSchema,
  CLOUD_SQL_INSTANCE_PATTERN,
  CLOUD_TOOLS,
  CORE_METHODS,
  MAIN_METHODS,
  REDSHIFT_CLUSTER_PATTERN,
  REDSHIFT_WORKGROUP_PATTERN,
  cloudConflict,
} from '#contracts/index';

// B10 (2.75.0): Google Cloud SQL IAM sign-in through the user's Cloud SQL Auth Proxy, and Amazon Redshift IAM sign-in
// for provisioned clusters and Serverless workgroups through the user's AWS CLI.

const redshift = (target: unknown, extra: Record<string, unknown> = {}) => ({
  kind: 'awsRedshiftIam',
  target,
  accessKeyId: null,
  profile: 'analytics',
  region: 'eu-west-1',
  ...extra,
});
const draft = (auth: unknown, extra: Record<string, unknown> = {}) =>
  ({ ssh: null, tunnel: null, auth, preConnect: null, ssl: { mode: 'require' }, ...extra }) as Parameters<
    typeof cloudConflict
  >[0];
const gcp = {
  kind: 'gcpCloudSqlIam',
  instance: 'shop-prod:europe-west4:shop-db',
  ipType: 'private',
} as const;

describe('Cloud SQL and Redshift IAM sign-in (2.75.0)', () => {
  it('signs in to a Redshift cluster or Serverless workgroup, with AWS credentials as RDS IAM has them', () => {
    expect(AuthConfigSchema.safeParse(redshift({ kind: 'cluster', clusterId: 'analytics' })).success).toBe(
      true,
    );
    expect(
      AuthConfigSchema.safeParse(redshift({ kind: 'serverless', workgroup: 'default-wg' })).success,
    ).toBe(true);
    for (const target of [
      { kind: 'cluster' },
      { kind: 'serverless', clusterId: 'x' },
      { kind: 'both' },
      null,
    ])
      expect(AuthConfigSchema.safeParse(redshift(target)).success, JSON.stringify(target)).toBe(false);
    expect(
      AuthConfigSchema.safeParse(redshift({ kind: 'cluster', clusterId: 'a' }, { accessKeyId: 'not-a-key' }))
        .success,
    ).toBe(false);
    for (const id of ['analytics', 'a', 'prod-cluster-1'])
      expect(REDSHIFT_CLUSTER_PATTERN.test(id), id).toBe(true);
    for (const id of ['-x', '1abc', 'Prod', 'a;b']) expect(REDSHIFT_CLUSTER_PATTERN.test(id), id).toBe(false);
    for (const wg of ['default-wg', 'abc']) expect(REDSHIFT_WORKGROUP_PATTERN.test(wg), wg).toBe(true);
    for (const wg of ['ab', '-wg', 'WG', 'a b']) expect(REDSHIFT_WORKGROUP_PATTERN.test(wg), wg).toBe(false);
  });

  it('names a Cloud SQL instance by its connection name', () => {
    for (const name of [
      'shop-prod:europe-west4:shop-db',
      'example.com:shop-prod:us-central1:db1',
      'my-project-123:northamerica-northeast1:pg',
    ])
      expect(CLOUD_SQL_INSTANCE_PATTERN.test(name), name).toBe(true);
    for (const name of [
      'shop-db',
      '-x:us-central1:db',
      'shop-prod:europe-west4',
      'Shop:us-central1:db',
      'a:b:c;d',
    ])
      expect(CLOUD_SQL_INSTANCE_PATTERN.test(name), name).toBe(false);
  });

  it('runs Cloud SQL sign-in through its own proxy: never with SSH or a tunnel, and TLS off to the proxy', () => {
    expect(cloudConflict(draft(gcp, { ssl: { mode: 'disable' } }))).toBeNull();
    expect(cloudConflict(draft(gcp))).toMatchObject({ reason: 'authTlsByProxy', field: 'ssl.mode' });
    expect(cloudConflict(draft(gcp, { ssl: { mode: 'disable' }, ssh: { hops: [] } }))).toMatchObject({
      reason: 'tunnelConflict',
      field: 'auth',
    });
    expect(cloudConflict(draft(gcp, { ssl: { mode: 'disable' }, sshServerId: 'srv1' }))).toMatchObject({
      reason: 'tunnelConflict',
    });
    expect(
      cloudConflict(draft(gcp, { ssl: { mode: 'disable' }, tunnel: { kind: 'kubernetes' } })),
    ).toMatchObject({ reason: 'tunnelConflict', field: 'auth' });
    // Redshift's temporary password is a password: TLS as RDS IAM's.
    const cluster = redshift({ kind: 'cluster', clusterId: 'analytics' });
    expect(cloudConflict(draft(cluster, { ssl: { mode: 'prefer' } }))).toMatchObject({
      reason: 'authNeedsTls',
    });
    expect(cloudConflict(draft(cluster))).toBeNull();
  });

  it('adds the Cloud SQL Auth Proxy as a cloud tool, its path a setting of this computer, its run approved by main', () => {
    expect(CLOUD_TOOLS).toContain('cloudSqlProxy');
    const tool = {
      tool: 'cloudSqlProxy',
      path: '/opt/homebrew/bin/cloud-sql-proxy',
      version: '2.14.1',
      configured: false,
      problem: null,
    };
    const tools = CORE_METHODS['connections.cloud.tools'].result;
    expect(tools.safeParse({ tools: CLOUD_TOOLS.map((name) => ({ ...tool, tool: name })) }).success).toBe(
      true,
    );
    const confirm = MAIN_METHODS['main.confirmProgram'].params;
    expect(
      confirm.safeParse({
        windowId: null,
        use: 'cloudSqlProxy',
        name: 'cloud-sql-proxy',
        program: '/x',
        args: [],
      }).success,
    ).toBe(true);
  });
});

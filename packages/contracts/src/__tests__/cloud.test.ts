import { describe, expect, it } from 'vitest';

import {
  cloudConflict,
  ConnectionConfigSchema,
  CORE_METHODS,
  SecretKeySchema,
  TestStepSchema,
  type AuthConfig,
  type TunnelConfig,
} from '../index';

// WP 4.1 for WP 5.19: cloud tunnels and cloud sign-in on a connection.

const draft = {
  name: 'rds',
  engine: 'postgres',
  groupId: null,
  color: null,
  environment: 'staging',
  safeMode: 'default',
  host: 'db.internal',
  port: 5432,
  socketPath: null,
  database: 'app',
  user: 'app',
  file: null,
  ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
} as const;

const ssm: TunnelConfig = {
  kind: 'awsSsm',
  target: 'i-0abc123',
  remoteHost: 'db.internal',
  remotePort: 5432,
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  profile: null,
  region: 'eu-west-1',
};
const kube: TunnelConfig = {
  kind: 'kubernetes',
  kubeconfig: null,
  context: 'prod',
  namespace: 'data',
  resource: { kind: 'service', name: 'postgres' },
  remotePort: 5432,
};
const iam: AuthConfig = { kind: 'awsRdsIam', accessKeyId: null, profile: null, region: 'eu-west-1' };
const save = CORE_METHODS['connections.save'].params;
const test = CORE_METHODS['connections.test'].params;
const sshHop = { alias: null, host: 'bastion', port: 22, user: 'me', auth: 'agent', keyFile: null };
const command = (output: string) => ({
  command: 'aws',
  args: [],
  env: {},
  cwd: null,
  output,
  timeoutSeconds: 30,
});

describe('cloud tunnels and sign-in (WP 4.1)', () => {
  it('saves and tests a connection with a tunnel and cloud sign-in', () => {
    for (const tunnel of [ssm, kube])
      for (const auth of [
        iam,
        { kind: 'gcpCloudSqlIam', instance: 'proj:region:db', ipType: 'private' } as const,
        { kind: 'azureEntra', tenantId: 'tid', clientId: 'cid', method: 'clientSecret' } as const,
        { kind: 'azureEntra', tenantId: null, clientId: null, method: 'default' } as const,
      ]) {
        expect(save.parse({ draft: { ...draft, tunnel, auth } }).draft).toMatchObject({ tunnel, auth });
        expect(test.safeParse({ draft: { ...draft, tunnel, auth } }).success).toBe(true);
      }
    expect(save.parse({ draft }).draft).not.toHaveProperty('tunnel');
  });

  it('names a conflict with a stable reason, which the handlers reject with (review of #141)', () => {
    expect(cloudConflict({ ...draft, ssh: { hops: [sshHop] }, tunnel: ssm })).toMatchObject({
      reason: 'tunnelConflict',
      field: 'tunnel',
    });
    expect(cloudConflict({ ...draft, ssh: { hops: [sshHop] }, tunnel: null })).toBeNull();
    for (const output of ['password', 'credentials'])
      expect(cloudConflict({ ...draft, auth: iam, preConnect: command(output) })).toMatchObject({
        reason: 'authConflict',
        field: 'auth',
      });
    expect(cloudConflict({ ...draft, auth: iam, preConnect: command('none') })).toBeNull();
    // The schema leaves conflicts to the handlers, so both targets answer INVALID_INPUT with data.reason.
    expect(save.safeParse({ draft: { ...draft, ssh: { hops: [sshHop] }, tunnel: kube } }).success).toBe(true);
  });

  it('needs a tenant and a client for a client secret sign-in, and a well-formed AWS key id', () => {
    const entra = { kind: 'azureEntra', tenantId: 'tid', clientId: 'cid', method: 'clientSecret' } as const;
    for (const missing of ['tenantId', 'clientId'] as const)
      expect(
        save.safeParse({ draft: { ...draft, auth: { ...entra, [missing]: null } } }).success,
        missing,
      ).toBe(false);
    for (const accessKeyId of ['akia-lower', 'SHORT', ''])
      expect(
        save.safeParse({ draft: { ...draft, tunnel: { ...ssm, accessKeyId } } }).success,
        accessKeyId,
      ).toBe(false);
    expect(
      save.safeParse({ draft: { ...draft, auth: { ...iam, accessKeyId: 'AKIAIOSFODNN7EXAMPLE' } } }).success,
    ).toBe(true);
  });

  it('never takes a tunnel or sign-in from a URL', () => {
    const parsed = CORE_METHODS['connections.parseUrl'].result.parse({
      draft: { ...draft, tunnel: ssm, auth: iam },
      warnings: [],
    });
    expect(parsed.draft).not.toHaveProperty('tunnel');
    expect(parsed.draft).not.toHaveProperty('auth');
  });

  it('bounds the tunnel fields and keeps v1 connections valid', () => {
    expect(save.safeParse({ draft: { ...draft, tunnel: { ...ssm, remotePort: 0 } } }).success).toBe(false);
    expect(save.safeParse({ draft: { ...draft, tunnel: { ...kube, namespace: '' } } }).success).toBe(false);
    expect(save.safeParse({ draft: { ...draft, auth: { kind: 'oracleWallet' } } }).success).toBe(false);
    const v1 = {
      ...draft,
      id: 'c1',
      order: 0,
      storedSecrets: ['dbPassword'],
      createdAt: 'x',
      updatedAt: 'x',
      lastUsedAt: null,
    };
    expect(ConnectionConfigSchema.parse(v1)).toEqual(v1);
  });

  it('adds the cloud secret and the tunnel and token test steps', () => {
    expect(SecretKeySchema.parse('cloudSecret')).toBe('cloudSecret');
    for (const step of ['tunnel', 'token'])
      expect(TestStepSchema.safeParse({ step, status: 'ok', durationMs: 3 }).success, step).toBe(true);
  });
});

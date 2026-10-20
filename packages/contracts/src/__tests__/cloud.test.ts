import { describe, expect, it } from 'vitest';

import {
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
const iam: AuthConfig = { kind: 'awsRdsIam', profile: null, region: 'eu-west-1' };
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
        { kind: 'azureEntra', tenantId: null, clientId: 'cid', method: 'clientSecret' } as const,
      ]) {
        expect(save.parse({ draft: { ...draft, tunnel, auth } }).draft).toMatchObject({ tunnel, auth });
        expect(test.safeParse({ draft: { ...draft, tunnel, auth } }).success).toBe(true);
      }
    expect(save.parse({ draft }).draft).not.toHaveProperty('tunnel');
  });

  it('refuses SSH with a cloud tunnel, and cloud sign-in with a password-printing pre-connect command', () => {
    const conflict = (patch: object) => {
      const parsed = save.safeParse({ draft: { ...draft, ...patch } });
      return parsed.success ? null : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    };
    expect(conflict({ ssh: { hops: [sshHop] }, tunnel: ssm })).toEqual([
      expect.stringMatching(/^draft\.tunnel: .*tunnelConflict/),
    ]);
    expect(conflict({ ssh: { hops: [sshHop] }, tunnel: null })).toBeNull();
    for (const output of ['password', 'credentials'])
      expect(conflict({ auth: iam, preConnect: command(output) })).toEqual([
        expect.stringMatching(/^draft\.auth: .*authConflict/),
      ]);
    expect(conflict({ auth: iam, preConnect: command('none') })).toBeNull();
    expect(test.safeParse({ draft: { ...draft, ssh: { hops: [sshHop] }, tunnel: kube } }).success).toBe(
      false,
    );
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

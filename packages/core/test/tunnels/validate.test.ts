import type { AuthConfig, ConnectionDraft, TunnelConfig } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  cloudProblems,
  pickerProblems,
  filterAwsProfiles,
  refuseCloudProblems,
  refusePickerProblems,
} from '#core/tunnels/validate';

// WP 5.19 plan §3.1.4, row by row: a cloud field that could become an option, a file or a command is refused at save,
// test and open, whatever saved it.

type Draft = Parameters<typeof cloudProblems>[0];

const SSM: Extract<TunnelConfig, { kind: 'awsSsm' }> = {
  kind: 'awsSsm',
  target: 'i-0123456789abcdef0',
  remoteHost: 'db.cluster-x.eu-west-1.rds.amazonaws.com',
  remotePort: 5432,
  accessKeyId: null,
  profile: 'dev',
  region: 'eu-west-1',
};
const KUBE: Extract<TunnelConfig, { kind: 'kubernetes' }> = {
  kind: 'kubernetes',
  kubeconfig: '/Users/ada/.kube/config',
  context: 'arn:aws:eks:eu-west-1:123456789012:cluster/prod',
  namespace: 'data',
  resource: { kind: 'service', name: 'postgres.primary' },
  remotePort: 5432,
};
const IAM: Extract<AuthConfig, { kind: 'awsRdsIam' }> = {
  kind: 'awsRdsIam',
  accessKeyId: null,
  profile: null,
  region: 'eu-west-1',
};
const ENTRA: AuthConfig = { kind: 'azureEntra', tenantId: null, clientId: null, method: 'default' };

const draft = (patch: Partial<Draft> = {}): Draft => ({
  engine: 'postgres',
  host: 'db.example.com',
  user: 'app',
  database: null,
  file: null,
  ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
  tunnel: null,
  auth: null,
  ...patch,
});
const ssm = (patch: Partial<typeof SSM>) => draft({ tunnel: { ...SSM, ...patch } });
const kube = (patch: Partial<typeof KUBE>) => draft({ tunnel: { ...KUBE, ...patch } });
const iam = (patch: Partial<typeof IAM> = {}, rest: Partial<Draft> = {}) =>
  draft({ auth: { ...IAM, ...patch }, ...rest });

describe('cloudProblems', () => {
  it('passes a connection with neither', () => {
    expect(cloudProblems(draft())).toEqual([]);
  });

  it('passes valid SSM, Kubernetes and sign-in fields', () => {
    expect(cloudProblems(ssm({}))).toEqual([]);
    expect(cloudProblems(ssm({ target: 'mi-0123456789abcdef0', remoteHost: '10.0.1.20' }))).toEqual([]);
    expect(cloudProblems(ssm({ target: 'ecs:cluster_task_abc-123.x', remoteHost: 'fd00::1' }))).toEqual([]);
    expect(cloudProblems(ssm({ profile: null, region: 'cn-north-1' }))).toEqual([]);
    expect(cloudProblems(kube({}))).toEqual([]);
    expect(
      cloudProblems(kube({ kubeconfig: null, context: null, resource: { kind: 'pod', name: 'pg-0' } })),
    ).toEqual([]);
    expect(cloudProblems(iam())).toEqual([]);
    expect(cloudProblems(draft({ auth: ENTRA }))).toEqual([]);
  });

  describe('tunnel.target (SSM)', () => {
    it.each([
      ['--endpoint-url=x', 'optionLike'],
      ['-i', 'optionLike'],
      ['i-xyz', 'format'],
      ['i-0123', 'format'],
      ['mi-0123456789abcdef', 'format'],
      ['ecs:a b', 'format'],
      ['i-0123456789abcdef0 ', 'format'],
    ])('%j is %s', (target, reason) => {
      expect(cloudProblems(ssm({ target }))).toEqual([{ field: 'tunnel.target', reason }]);
    });
  });

  describe('tunnel.remoteHost', () => {
    it.each([
      ['a b', 'format'],
      [';rm -rf ~', 'format'],
      ['-db', 'optionLike'],
      ['db.', 'format'],
      ['https://db', 'optionLike'],
    ])('%j is %s', (remoteHost, reason) => {
      expect(cloudProblems(ssm({ remoteHost }))).toEqual([{ field: 'tunnel.remoteHost', reason }]);
    });
  });

  describe('profile and region', () => {
    it.each([
      ['-x', 'optionLike'],
      ['a b', 'format'],
      ['file://x', 'optionLike'],
      ['a'.repeat(129), 'format'],
    ])('profile %j is %s', (profile, reason) => {
      expect(cloudProblems(ssm({ profile }))).toEqual([{ field: 'tunnel.profile', reason }]);
      expect(cloudProblems(iam({ profile }))).toEqual([{ field: 'auth.profile', reason }]);
    });

    it('accepts the profile characters AWS allows', () => {
      expect(cloudProblems(ssm({ profile: 'Ada_+=,.@-dev' }))).toEqual([]);
    });

    it.each([
      ['EU-west-1', 'format'],
      ['eu-west', 'format'],
      ['--region=x', 'optionLike'],
    ])('region %j is %s', (region, reason) => {
      expect(cloudProblems(ssm({ region }))).toEqual([{ field: 'tunnel.region', reason }]);
    });
  });

  describe('accessKeyId', () => {
    it('refuses a malformed key, and a key together with a profile', () => {
      expect(cloudProblems(ssm({ accessKeyId: 'akia', profile: null }))).toEqual([
        { field: 'tunnel.accessKeyId', reason: 'format' },
      ]);
      expect(cloudProblems(ssm({ accessKeyId: 'AKIAIOSFODNN7EXAMPLE', profile: 'dev' }))).toEqual([
        { field: 'tunnel.profile', reason: 'format' },
      ]);
      expect(cloudProblems(iam({ accessKeyId: 'AKIAIOSFODNN7EXAMPLE', profile: 'dev' }))).toEqual([
        { field: 'auth.profile', reason: 'format' },
      ]);
      expect(cloudProblems(ssm({ accessKeyId: 'AKIAIOSFODNN7EXAMPLE', profile: null }))).toEqual([]);
    });
  });

  describe('Kubernetes', () => {
    it('refuses a context with a control character, a leading - or over 253', () => {
      expect(cloudProblems(kube({ context: 'prod\n--token=x' }))).toEqual([
        { field: 'tunnel.context', reason: 'format' },
      ]);
      expect(cloudProblems(kube({ context: '-x' }))).toEqual([
        { field: 'tunnel.context', reason: 'optionLike' },
      ]);
      expect(cloudProblems(kube({ context: 'c'.repeat(254) }))).toEqual([
        { field: 'tunnel.context', reason: 'format' },
      ]);
    });

    it.each([
      ['a b', 'format'],
      ['Data', 'format'],
      ['data-', 'format'],
      ['a'.repeat(64), 'format'],
      ['--kubeconfig=/tmp/x', 'optionLike'],
    ])('namespace %j is %s', (namespace, reason) => {
      expect(cloudProblems(kube({ namespace }))).toEqual([{ field: 'tunnel.namespace', reason }]);
    });

    it.each([
      ['pg 0', 'format'],
      ['-pg', 'optionLike'],
      ['pg..0', 'format'],
      [`${'a'.repeat(63)}.`.repeat(4).slice(0, 254), 'format'],
    ])('resource name %j is %s', (name, reason) => {
      expect(cloudProblems(kube({ resource: { kind: 'pod', name } }))).toEqual([
        { field: 'tunnel.resource.name', reason },
      ]);
    });

    it('refuses a kubeconfig that is not absolute or holds a control character', () => {
      expect(cloudProblems(kube({ kubeconfig: 'relative/config' }))).toEqual([
        { field: 'tunnel.kubeconfig', reason: 'format' },
      ]);
      expect(cloudProblems(kube({ kubeconfig: '/tmp/a\nb' }))).toEqual([
        { field: 'tunnel.kubeconfig', reason: 'format' },
      ]);
      expect(cloudProblems(kube({ kubeconfig: '-x' }))).toEqual([
        { field: 'tunnel.kubeconfig', reason: 'optionLike' },
      ]);
      expect(cloudProblems(kube({ kubeconfig: 'C:\\Users\\ada\\config' }), 'win32')).toEqual([]);
      expect(cloudProblems(kube({ kubeconfig: '\\\\server\\share\\config' }), 'win32')).toEqual([
        { field: 'tunnel.kubeconfig', reason: 'format' },
      ]);
    });
  });

  it('refuses a tunnel on an engine with no host', () => {
    for (const engine of ['sqlite', 'duckdb'])
      expect(cloudProblems({ ...kube({}), engine })).toEqual([{ field: 'tunnel', reason: 'engine' }]);
  });

  it('refuses a tunnel on a libSQL file, and takes one to a libSQL server (review of #490, L3)', () => {
    expect(cloudProblems({ ...kube({}), engine: 'libsql', file: '/data/app.db' })).toEqual([
      { field: 'tunnel', reason: 'engine' },
    ]);
    expect(cloudProblems({ ...kube({}), engine: 'libsql', file: null })).toEqual([]);
  });

  describe('awsRdsIam', () => {
    it('needs postgres, mysql or mariadb', () => {
      for (const engine of ['postgres', 'mysql', 'mariadb'])
        expect(cloudProblems(iam({}, { engine }))).toEqual([]);
      for (const engine of ['sqlite', 'redshift', 'sqlserver'])
        expect(cloudProblems(iam({}, { engine }))).toContainEqual({ field: 'auth', reason: 'engine' });
    });

    it('needs a host by the remote host rule', () => {
      expect(cloudProblems(iam({}, { host: 'a b' }))).toEqual([{ field: 'host', reason: 'format' }]);
      expect(cloudProblems(iam({}, { host: null }))).toEqual([{ field: 'host', reason: 'missing' }]);
    });

    it.each([
      ['-u', 'optionLike'],
      ['file:///x', 'optionLike'],
      ['fileb://x', 'optionLike'],
      ['https://x', 'optionLike'],
      ['HTTP://x', 'optionLike'],
      ['app\nx', 'format'],
    ])('refuses the user %j as %s', (user, reason) => {
      expect(cloudProblems(iam({}, { user }))).toEqual([{ field: 'user', reason }]);
    });

    it('needs a user', () => {
      expect(cloudProblems(iam({}, { user: null }))).toEqual([{ field: 'user', reason: 'missing' }]);
      expect(cloudProblems(iam({}, { user: '' }))).toEqual([{ field: 'user', reason: 'missing' }]);
    });
  });

  describe('azureEntra', () => {
    it('needs postgres or mysql, and a user', () => {
      expect(cloudProblems(draft({ auth: ENTRA, engine: 'mysql' }))).toEqual([]);
      expect(cloudProblems(draft({ auth: ENTRA, engine: 'mariadb' }))).toEqual([
        { field: 'auth', reason: 'engine' },
      ]);
      expect(cloudProblems(draft({ auth: ENTRA, user: null }))).toEqual([
        { field: 'user', reason: 'missing' },
      ]);
    });
  });

  // B10 (2.75.0): the proxy's instance argument, and the user it signs in as.
  it('checks Cloud SQL sign-in’s engine, instance name and user', () => {
    const gcp = (instance: string, rest: Partial<Draft> = {}) =>
      draft({ auth: { kind: 'gcpCloudSqlIam', instance, ipType: 'private' }, ...rest });
    expect(cloudProblems(gcp('shop-prod:europe-west4:shop-db'))).toEqual([]);
    expect(cloudProblems(gcp('shop-prod:europe-west4:shop-db', { engine: 'mysql' }))).toEqual([]);
    expect(cloudProblems(gcp('-x', { engine: 'sqlite', user: null }))).toEqual([
      { field: 'auth', reason: 'engine' },
      { field: 'auth.instance', reason: 'optionLike' },
      { field: 'user', reason: 'missing' },
    ]);
    expect(cloudProblems(gcp('shop-db'))).toEqual([{ field: 'auth.instance', reason: 'format' }]);
  });

  // B10 (2.75.0): the cluster or workgroup and the database go into the AWS CLI's argv; Redshift names the user.
  it('checks Redshift sign-in’s engine, target, database and AWS credentials', () => {
    const redshift = (target: unknown, rest: Partial<Draft> = {}, auth: Record<string, unknown> = {}) =>
      draft({
        engine: 'redshift',
        user: null,
        auth: {
          kind: 'awsRedshiftIam',
          target,
          accessKeyId: null,
          profile: 'dev',
          region: 'eu-west-1',
          ...auth,
        },
        ...rest,
      } as Partial<Draft>);
    expect(cloudProblems(redshift({ kind: 'cluster', clusterId: 'analytics' }, { database: 'dev' }))).toEqual(
      [],
    );
    expect(cloudProblems(redshift({ kind: 'serverless', workgroup: 'default-wg' }))).toEqual([]);
    expect(
      cloudProblems(
        redshift({ kind: 'cluster', clusterId: 'Analytics' }, { engine: 'postgres', database: 'file:///x' }),
      ),
    ).toEqual([
      { field: 'auth', reason: 'engine' },
      { field: 'auth.target.clusterId', reason: 'format' },
      { field: 'database', reason: 'optionLike' },
    ]);
    expect(
      cloudProblems(
        redshift(
          { kind: 'serverless', workgroup: 'wg' },
          {},
          { region: 'mars', accessKeyId: 'x', profile: null },
        ),
      ),
    ).toEqual([
      { field: 'auth.target.workgroup', reason: 'format' },
      { field: 'auth.accessKeyId', reason: 'format' },
      { field: 'auth.region', reason: 'format' },
    ]);
  });

  it('lists every problem, tunnel first', () => {
    const problems = cloudProblems({
      ...draft({ host: 'a b', user: '-u' }),
      tunnel: { ...SSM, target: '-t', profile: '-p' },
      auth: IAM,
    });
    expect(problems.map((p) => p.field)).toEqual(['tunnel.target', 'tunnel.profile', 'host', 'user']);
  });
});

describe('refuseCloudProblems', () => {
  it('throws INVALID_INPUT with reason cloudField and the problems', () => {
    expect(() => refuseCloudProblems(ssm({ target: '--endpoint-url=https://evil' }))).toThrow(
      expect.objectContaining({
        code: 'INVALID_INPUT',
        message: "tunnel.target isn't valid",
        data: { reason: 'cloudField', problems: [{ field: 'tunnel.target', reason: 'optionLike' }] },
      }),
    );
  });

  it('passes a valid draft', () => {
    expect(() => refuseCloudProblems(ssm({}) as Draft & Pick<ConnectionDraft, 'ssl'>)).not.toThrow();
  });
});

describe('refusePickerProblems', () => {
  it('throws INVALID_INPUT with reason cloudField and the parameter that failed, and passes valid ones', () => {
    expect(() => refusePickerProblems({ kubeconfig: null, context: '--token=x' }, 'linux')).toThrow(
      expect.objectContaining({
        code: 'INVALID_INPUT',
        message: "context isn't valid",
        data: { reason: 'cloudField', problems: [{ field: 'context', reason: 'optionLike' }] },
      }),
    );
    expect(() =>
      refusePickerProblems({ kubeconfig: null, context: 'staging', namespace: 'data' }, 'linux'),
    ).not.toThrow();
  });
});

describe('filterAwsProfiles', () => {
  it('keeps only names that pass the profile rule', () => {
    expect(filterAwsProfiles(['default', '-x', 'dev', 'bad name', 'file://x', 'prod@corp', ''])).toEqual([
      'default',
      'dev',
      'prod@corp',
    ]);
  });
});

describe('pickerProblems (review of #490, L5)', () => {
  it("checks the Kubernetes pickers' parameters by the tunnel fields' rules", () => {
    expect(pickerProblems({ kubeconfig: null, context: 'prod', namespace: 'data' }, 'linux')).toEqual([]);
    expect(pickerProblems({ kubeconfig: '/home/me/.kube/config' }, 'linux')).toEqual([]);
    expect(
      pickerProblems({ kubeconfig: 'config', context: '--kubeconfig=/x', namespace: 'A b' }, 'linux'),
    ).toEqual([
      { field: 'kubeconfig', reason: 'format' },
      { field: 'context', reason: 'optionLike' },
      { field: 'namespace', reason: 'format' },
    ]);
    expect(pickerProblems({ kubeconfig: null, context: 'a\nb' }, 'linux')).toEqual([
      { field: 'context', reason: 'format' },
    ]);
  });
});

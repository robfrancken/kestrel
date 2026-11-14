import type { AuthConfig, ConnectionConfig, ConnectionDraft, TunnelConfig } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { ids, record, setup } from './helpers';

// WP 5.19 PR 1 (plan §5.2): the cloud pickers, the open's tunnel and sign-in states, sign-in only over TLS, and the
// mock's stand-in for the core's cloud field checks.

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());
const start = (scenario?: 'cloudToolsMissing') => {
  const harness = setup(scenario ? { scenario } : {});
  teardown = harness.close;
  return harness;
};

const TLS = { mode: 'verify-full', caFile: null, certFile: null, keyFile: null } as const;
const TUNNEL: TunnelConfig = {
  kind: 'kubernetes',
  kubeconfig: null,
  context: 'staging',
  namespace: 'data',
  resource: { kind: 'service', name: 'mysql' },
  remotePort: 3306,
};
const AUTH: AuthConfig = { kind: 'awsRdsIam', accessKeyId: null, profile: null, region: 'eu-west-1' };

const draftOf = (config: ConnectionConfig, changes: Partial<ConnectionDraft>): ConnectionDraft => ({
  ...config,
  ...changes,
});

describe('the cloud pickers', () => {
  it('lists aws, the plugin, kubectl and the Cloud SQL Auth Proxy found, and az missing', async () => {
    const { core } = start();
    const { tools } = await core.connections.cloud.tools();
    expect(tools.map((t) => [t.tool, t.problem])).toEqual([
      ['aws', null],
      ['sessionManagerPlugin', null],
      ['kubectl', null],
      ['az', 'missing'],
      ['cloudSqlProxy', null],
    ]);
  });

  it('lists no session-manager-plugin under cloudToolsMissing', async () => {
    const { core } = start('cloudToolsMissing');
    const { tools } = await core.connections.cloud.tools();
    expect(tools.find((t) => t.tool === 'sessionManagerPlugin')).toMatchObject({
      path: null,
      problem: 'missing',
    });
  });

  it('lists profiles, contexts (one signing in through an exec plugin), namespaces and targets', async () => {
    const { core } = start();
    expect((await core.connections.cloud.awsProfiles()).profiles).toHaveLength(2);
    const { contexts } = await core.connections.cloud.kubeContexts({ kubeconfig: null });
    expect(contexts).toHaveLength(2);
    expect(contexts.filter((c) => c.signIn !== null)).toHaveLength(1);
    // A secret-named flag's value is masked before it reaches the renderer (review of #479, L3).
    const signIn = contexts.find((c) => c.signIn !== null)?.signIn;
    expect(signIn?.args.slice(signIn.args.indexOf('--token'))).toEqual(['--token', '••••']);
    const { namespaces, listable } = await core.connections.cloud.kubeNamespaces({
      kubeconfig: null,
      context: contexts[0]?.name ?? null,
    });
    expect(namespaces).toHaveLength(3);
    expect(listable).toBe(true);
    const { targets } = await core.connections.cloud.kubeTargets({
      kubeconfig: null,
      context: null,
      namespace: namespaces[0] ?? 'default',
    });
    expect(targets.map((t) => t.kind).sort()).toEqual(['pod', 'service']);
    expect(targets.every((t) => t.ports.length > 0)).toBe(true);
  });
});

describe('the pickers refuse parameters that read as options (review of #479, L1)', () => {
  it('refuses an option-like context or namespace, and a relative kubeconfig', async () => {
    const { core } = start();
    const refused = { code: 'INVALID_INPUT' };
    await expect(
      core.connections.cloud.kubeNamespaces({ kubeconfig: null, context: '-x' }),
    ).rejects.toMatchObject(refused);
    await expect(
      core.connections.cloud.kubeTargets({ kubeconfig: null, context: null, namespace: '--all' }),
    ).rejects.toMatchObject(refused);
    await expect(core.connections.cloud.kubeContexts({ kubeconfig: 'config' })).rejects.toMatchObject(
      refused,
    );
  });
});

describe('opening through the cloud', () => {
  it('opens a tunnelled, signed-in connection through tunnelConnecting and signingIn', async () => {
    const { core } = start();
    const config = await core.connections.get({ id: ids.stagingShop });
    await core.connections.save({ draft: draftOf(config, { ssl: TLS, tunnel: TUNNEL, auth: AUTH }) });
    const events = record(core, ['connection.state']);
    await core.connections.open({ id: ids.stagingShop });
    expect(events.map((e) => e.payload.state)).toEqual([
      'opening',
      'tunnelConnecting',
      'signingIn',
      'connecting',
      'ready',
    ]);
  });

  it('opens and tests Cloud SQL through its proxy, a tunnel with no token (B10)', async () => {
    const { core } = start();
    const config = await core.connections.get({ id: ids.stagingShop });
    const draft = draftOf(config, {
      ssh: null,
      sshServerId: null,
      ssl: { ...TLS, mode: 'disable', caFile: null },
      auth: { kind: 'gcpCloudSqlIam', instance: 'shop-prod:europe-west4:shop-db', ipType: 'public' },
    });
    await core.connections.save({ draft });
    const events = record(core, ['connection.state']);
    await core.connections.open({ id: ids.stagingShop });
    expect(events.map((e) => e.payload.state)).toEqual([
      'opening',
      'tunnelConnecting',
      'connecting',
      'ready',
    ]);
    const { steps } = await core.connections.test({ draft });
    expect(steps.find((s) => s.step === 'tunnel')?.message).toBe(
      'Cloud SQL Auth Proxy to shop-prod:europe-west4:shop-db',
    );
    expect(steps.map((s) => s.step)).not.toContain('token');
  });

  it('refuses sign-in without TLS on save and test, and a row saved without it on open', async () => {
    const { core, mock } = start();
    const config = await core.connections.get({ id: ids.stagingShop });
    const plain = draftOf(config, { ssl: { ...TLS, mode: 'prefer' }, auth: AUTH });
    const refused = { code: 'INVALID_INPUT', data: { reason: 'authNeedsTls', field: 'ssl.mode' } };
    await expect(core.connections.save({ draft: plain })).rejects.toMatchObject(refused);
    await expect(core.connections.test({ draft: plain })).rejects.toMatchObject(refused);
    // A row saved before 2.45.0 never passed the check.
    mock.state.connections.set(ids.stagingShop, { ...config, ssl: plain.ssl, auth: AUTH });
    await expect(core.connections.open({ id: ids.stagingShop })).rejects.toMatchObject(refused);
  });

  it('refuses a cloud field that starts with - as cloudField, on save, test and open', async () => {
    const { core, mock } = start();
    const config = await core.connections.get({ id: ids.stagingShop });
    const optionLike = draftOf(config, { tunnel: { ...TUNNEL, namespace: '--kubeconfig=/tmp/x' } });
    const refused = {
      code: 'INVALID_INPUT',
      data: { reason: 'cloudField', problems: [{ field: 'tunnel.namespace', reason: 'optionLike' }] },
    };
    await expect(core.connections.save({ draft: optionLike })).rejects.toMatchObject(refused);
    await expect(core.connections.test({ draft: optionLike })).rejects.toMatchObject(refused);
    mock.state.connections.set(ids.stagingShop, { ...config, tunnel: optionLike.tunnel ?? null });
    await expect(core.connections.open({ id: ids.stagingShop })).rejects.toMatchObject(refused);
    // The AWS CLI reads a file:// or URL value as a file or a URL, so the IAM user can't start with one (L1).
    for (const user of ['-u', 'file:///etc/passwd', 'fileb://key', 'https://x', 'http://x'])
      await expect(
        core.connections.save({ draft: draftOf(config, { ssl: TLS, auth: AUTH, user }) }),
        user,
      ).rejects.toMatchObject({
        data: { reason: 'cloudField', problems: [{ field: 'user', reason: 'optionLike' }] },
      });
    await expect(
      core.connections.save({ draft: draftOf(config, { ssl: TLS, auth: AUTH, user: 'a\u0007b' }) }),
    ).rejects.toMatchObject({ data: { problems: [{ field: 'user', reason: 'format' }] } });
    await expect(
      core.connections.save({ draft: draftOf(config, { ssl: TLS, user: '-u' }) }),
    ).resolves.toMatchObject({ user: '-u' });
    const controlled = draftOf(config, { ssl: TLS, auth: { ...AUTH, profile: 'dev\nx' } });
    await expect(core.connections.save({ draft: controlled })).rejects.toMatchObject({
      data: { reason: 'cloudField', problems: [{ field: 'auth.profile', reason: 'format' }] },
    });
  });

  it('withholds the saved password from a test whose tunnel or sign-in moved (amendment after #466)', async () => {
    const { core } = start();
    const config = await core.connections.get({ id: ids.stagingShop });
    const saved = await core.connections.save({
      draft: draftOf(config, { ssl: TLS, tunnel: TUNNEL, auth: null, secrets: { dbPassword: 'pw' } }),
    });
    const auth = async (changes: Partial<ConnectionDraft>) => {
      const { steps } = await core.connections.test({ draft: draftOf(saved, changes) });
      return steps.find((s) => s.step === 'auth')?.status;
    };
    expect(await auth({})).toBe('ok');
    expect(await auth({ tunnel: { ...TUNNEL, namespace: 'other' } })).toBe('error');
    expect(await auth({ tunnel: { ...TUNNEL, context: 'prod' } })).toBe('error');
    expect(await auth({ auth: AUTH })).toBe('error');
  });
});

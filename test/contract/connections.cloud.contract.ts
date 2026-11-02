import type { AuthConfig, ConnectionDraft, TunnelConfig } from '@suite/contracts';
import { expect } from 'vitest';

import { contract } from './_harness';

// connections.cloud.* and the cloud fields' checks (WP 5.19, 2.45.0, 02 §5.av). The pickers run the user's own cloud
// tools, which the core finds and runs from WP 5.19 PRs 2 to 4; until each lands, its case runs on the mock only. The
// tools' status and the cloud field checks are the core's from PR 2.

const draft = (extra: Partial<ConnectionDraft> = {}): ConnectionDraft => ({
  name: 'Cloud',
  engine: 'postgres',
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: 'db.internal',
  port: 5432,
  socketPath: null,
  database: 'app',
  user: 'app',
  file: null,
  ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
  ...extra,
});

const TUNNEL: TunnelConfig = {
  kind: 'kubernetes',
  kubeconfig: null,
  context: 'staging',
  namespace: 'data',
  resource: { kind: 'service', name: 'postgres' },
  remotePort: 5432,
};
const IAM: AuthConfig = { kind: 'awsRdsIam', accessKeyId: null, profile: null, region: 'eu-west-1' };
const ENTRA: AuthConfig = { kind: 'azureEntra', tenantId: null, clientId: null, method: 'default' };
const tls = (mode: ConnectionDraft['ssl']['mode']): ConnectionDraft['ssl'] => ({
  mode,
  caFile: null,
  certFile: null,
  keyFile: null,
});

contract('connections.cloud', ({ test }) => {
  test('lists the cloud tools with their status', async ({ core }) => {
    const { tools } = await core.connections.cloud.tools();
    expect(tools.map((t) => t.tool)).toEqual(['aws', 'sessionManagerPlugin', 'kubectl', 'az']);
    // A tool found nowhere has no path; one whose configured path can't run keeps it (review of #490, L4).
    for (const tool of tools)
      if (!tool.configured) expect(tool.path === null).toBe(tool.problem === 'missing');
  });

  test(
    'lists AWS profiles',
    async ({ core }) => {
      const { profiles } = await core.connections.cloud.awsProfiles();
      expect(profiles.length).toBeGreaterThan(0);
    },
    { mockOnly: '5.19' },
  );

  test(
    'lists kube contexts, namespaces and targets',
    async ({ core }) => {
      const { contexts } = await core.connections.cloud.kubeContexts({ kubeconfig: null });
      const context = contexts.find((c) => c.current)?.name ?? null;
      const { namespaces } = await core.connections.cloud.kubeNamespaces({ kubeconfig: null, context });
      expect(namespaces.length).toBeGreaterThan(0);
      const { targets } = await core.connections.cloud.kubeTargets({
        kubeconfig: null,
        context,
        namespace: namespaces[0] ?? 'default',
      });
      expect(targets.length).toBeGreaterThan(0);
    },
    { mockOnly: '5.19' },
  );

  // Review of #479 (M1): the schema refuses these before any handler runs, so both targets answer alike.
  test('refuses picker parameters that read as options or are not absolute', async ({ core }) => {
    const refused = { code: 'INVALID_INPUT' };
    await expect(
      core.connections.cloud.kubeNamespaces({ kubeconfig: null, context: '-x' }),
    ).rejects.toMatchObject(refused);
    await expect(
      core.connections.cloud.kubeTargets({ kubeconfig: null, context: null, namespace: 'Not A Label' }),
    ).rejects.toMatchObject(refused);
    await expect(
      core.connections.cloud.kubeContexts({ kubeconfig: 'relative/config' }),
    ).rejects.toMatchObject(refused);
  });

  test('refuses sign-in without TLS, and Azure Entra ID below verify-full', async ({ core }) => {
    const refusals: ConnectionDraft[] = [
      draft({ auth: IAM, ssl: tls('disable') }),
      draft({ auth: IAM, ssl: tls('prefer') }),
      draft({ auth: ENTRA, ssl: tls('require') }),
      draft({ auth: ENTRA, ssl: tls('verify-ca') }),
    ];
    for (const refused of refusals)
      for (const call of [core.connections.save, core.connections.test])
        await expect(call({ draft: refused }), refused.ssl.mode).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'authNeedsTls', field: 'ssl.mode' },
        });
    const saved = await core.connections.save({ draft: draft({ auth: ENTRA }) });
    expect(saved.auth).toEqual(ENTRA);
  });

  test('refuses a cloud field that reads as an option', async ({ core }) => {
    const optionLike = draft({ tunnel: { ...TUNNEL, namespace: '--kubeconfig=/tmp/x' } });
    for (const call of [core.connections.save, core.connections.test])
      await expect(call({ draft: optionLike })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'cloudField', problems: [{ field: 'tunnel.namespace', reason: 'optionLike' }] },
      });
  });
});

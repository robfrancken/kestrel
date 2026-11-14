import type { CloudToolStatus, KubeContext, KubeTarget } from '@suite/contracts';

import type { Scenario } from './scenarios';

// WP 5.19 (plan §5.2): what the user's own cloud tools would list. aws, its Session Manager plugin, kubectl and the
// Cloud SQL Auth Proxy (2.74.0) are found; az isn't (Azure sign-in is optional), and the cloudToolsMissing scenario has
// no plugin either.

export function cloudTools(scenario: Pick<Scenario, 'cloudToolsMissing'>): CloudToolStatus[] {
  const found = (tool: CloudToolStatus['tool'], path: string, version: string): CloudToolStatus => ({
    tool,
    path,
    version,
    configured: false,
    problem: null,
  });
  const missing = (tool: CloudToolStatus['tool']): CloudToolStatus => ({
    tool,
    path: null,
    version: null,
    configured: false,
    problem: 'missing',
  });
  return [
    found('aws', '/opt/homebrew/bin/aws', '2.31.4'),
    scenario.cloudToolsMissing === true
      ? missing('sessionManagerPlugin')
      : found('sessionManagerPlugin', '/usr/local/bin/session-manager-plugin', '1.2.707.0'),
    found('kubectl', '/opt/homebrew/bin/kubectl', '1.34.1'),
    missing('az'),
    // B10 (2.74.0): Google's Cloud SQL Auth Proxy, for Cloud SQL sign-in.
    found('cloudSqlProxy', '/opt/homebrew/bin/cloud-sql-proxy', '2.14.1'),
  ];
}

export const AWS_PROFILES: readonly string[] = ['default', 'staging-admin'];

export const KUBE_CONTEXTS: readonly KubeContext[] = [
  { name: 'kind-dev', cluster: 'kind-dev', namespace: 'default', current: true, signIn: null },
  {
    name: 'eks-staging',
    cluster: 'arn:aws:eks:eu-west-1:123456789012:cluster/staging',
    namespace: null,
    current: false,
    signIn: {
      command: 'aws',
      // A secret-named flag's value arrives masked, as the core masks it (plan change 8).
      args: [
        '--region',
        'eu-west-1',
        'eks',
        'get-token',
        '--cluster-name',
        'staging',
        '--output',
        'json',
        '--token',
        '••••',
      ],
    },
  },
];

export const KUBE_NAMESPACES: readonly string[] = ['default', 'data', 'kube-system'];

export const KUBE_TARGETS: readonly KubeTarget[] = [
  { kind: 'service', name: 'postgres', ports: [{ port: 5432, name: 'postgres' }] },
  { kind: 'pod', name: 'postgres-0', ports: [{ port: 5432, name: null }] },
];

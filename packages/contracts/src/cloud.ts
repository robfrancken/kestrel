import { z } from 'zod';

// WP 4.1 for WP 5.19 (cloud connections): a cloud tunnel instead of SSH, and sign-in with a cloud identity instead of a
// password. Both are new optional fields on a connection; absent or null keeps the v1 behaviour. Neither is ever set
// from a URL or an imported file (database 1.x E16): a tunnel runs a program. Until 5.19 the core refuses to open or
// test a connection with either, so it never connects straight to `host` or sends the stored password instead.

export type TunnelConfig =
  | {
      kind: 'awsSsm';
      target: string; // the instance or ECS task id
      remoteHost: string;
      remotePort: number;
      profile: string | null; // ~/.aws profile; null = the default chain
      region: string | null;
    }
  | {
      kind: 'kubernetes';
      kubeconfig: string | null; // a path the user chose (grant 'key'); null = the default
      context: string | null;
      namespace: string;
      resource: { kind: 'pod' | 'service'; name: string };
      remotePort: number;
    };

export type AuthConfig =
  | { kind: 'awsRdsIam'; profile: string | null; region: string | null }
  | { kind: 'gcpCloudSqlIam'; instance: string; ipType: 'public' | 'private' | 'psc' }
  | {
      kind: 'azureEntra';
      tenantId: string | null;
      clientId: string | null;
      method: 'default' | 'clientSecret';
    };

const name = z.string().min(1).max(253);
const port = z.number().int().min(1).max(65535);
const optional = z.string().min(1).max(253).nullable();

export const TunnelConfigSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('awsSsm'),
    target: name,
    remoteHost: name,
    remotePort: port,
    profile: optional,
    region: optional,
  }),
  z.object({
    kind: z.literal('kubernetes'),
    kubeconfig: z.string().min(1).max(4096).nullable(),
    context: optional,
    namespace: name,
    resource: z.object({ kind: z.enum(['pod', 'service']), name }),
    remotePort: port,
  }),
]);

export const AuthConfigSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('awsRdsIam'), profile: optional, region: optional }),
  z.object({
    kind: z.literal('gcpCloudSqlIam'),
    instance: name,
    ipType: z.enum(['public', 'private', 'psc']),
  }),
  z.object({
    kind: z.literal('azureEntra'),
    tenantId: optional,
    clientId: optional,
    method: z.enum(['default', 'clientSecret']),
  }),
]);

/**
 * The combinations a connection may not have, as zod issues: an SSH tunnel and a cloud tunnel together, and cloud
 * sign-in together with a pre-connect command that outputs a password (E14). `connections.save` and `connections.test`
 * check them.
 */
export function cloudConflicts(
  draft: {
    ssh: unknown;
    tunnel?: TunnelConfig | null | undefined;
    auth?: AuthConfig | null | undefined;
    preConnect?: { output: string } | null | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (draft.ssh !== null && draft.tunnel)
    ctx.addIssue({
      code: 'custom',
      path: ['tunnel'],
      message: "A connection can't use SSH and a cloud tunnel together (tunnelConflict)",
    });
  if (draft.auth && (draft.preConnect?.output === 'password' || draft.preConnect?.output === 'credentials'))
    ctx.addIssue({
      code: 'custom',
      path: ['auth'],
      message:
        "Cloud sign-in replaces the password, so the pre-connect command can't output one (authConflict)",
    });
}

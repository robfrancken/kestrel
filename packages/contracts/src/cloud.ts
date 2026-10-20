import { z } from 'zod';

// WP 4.1 for WP 5.19 (cloud connections): a cloud tunnel instead of SSH, and sign-in with a cloud identity instead of a
// password. Both are new optional fields on a connection; absent or null keeps the v1 behaviour. Neither is ever set
// from a URL or an imported file (database 1.x E16): a tunnel runs a program. Until 5.19 the core refuses to open or
// test a connection with either, so it never connects straight to `host` or sends the stored password instead.

// AWS credentials: `accessKeyId` with the connection's `cloudSecret` as its secret access key, or null for the profile
// (or the default chain). One `cloudSecret` per connection, so a tunnel and sign-in that both name a key name the same.

export type TunnelConfig =
  | {
      kind: 'awsSsm';
      target: string; // the instance or ECS task id
      remoteHost: string;
      remotePort: number;
      accessKeyId: string | null;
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
  | { kind: 'awsRdsIam'; accessKeyId: string | null; profile: string | null; region: string | null }
  | { kind: 'gcpCloudSqlIam'; instance: string; ipType: 'public' | 'private' | 'psc' }
  | {
      kind: 'azureEntra';
      tenantId: string | null; // required with clientSecret
      clientId: string | null; // required with clientSecret
      method: 'default' | 'clientSecret'; // clientSecret: the connection's `cloudSecret`
    };

/** `data.reason` of the INVALID_INPUT that `connections.save` and `connections.test` reject a conflict with. */
export type CloudConflictReason = 'tunnelConflict' | 'authConflict';

const name = z.string().min(1).max(253);
const port = z.number().int().min(1).max(65535);
const optional = z.string().min(1).max(253).nullable();
const accessKeyId = z
  .string()
  .regex(/^[A-Z0-9]{16,128}$/)
  .nullable();

export const TunnelConfigSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('awsSsm'),
    target: name,
    remoteHost: name,
    remotePort: port,
    accessKeyId,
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

export const AuthConfigSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('awsRdsIam'), accessKeyId, profile: optional, region: optional }),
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
  ])
  .superRefine((auth, ctx) => {
    if (auth.kind !== 'azureEntra' || auth.method !== 'clientSecret') return;
    for (const field of ['tenantId', 'clientId'] as const)
      if (auth[field] === null)
        ctx.addIssue({ code: 'custom', path: [field], message: `A client secret sign-in needs a ${field}` });
  });

/**
 * The combination a connection may not have, or null: an SSH tunnel and a cloud tunnel together (`tunnelConflict`),
 * or cloud sign-in together with a pre-connect command that outputs a password (`authConflict`, E14). The core and
 * the mock check it in `connections.save` and `connections.test`, before anything else about the cloud fields, and
 * reject INVALID_INPUT with `data: { reason, field }`.
 */
export function cloudConflict(draft: {
  ssh: unknown;
  tunnel?: TunnelConfig | null | undefined;
  auth?: AuthConfig | null | undefined;
  preConnect?: { output: string } | null | undefined;
}): { reason: CloudConflictReason; field: 'tunnel' | 'auth'; message: string } | null {
  if (draft.ssh !== null && draft.ssh !== undefined && draft.tunnel)
    return {
      reason: 'tunnelConflict',
      field: 'tunnel',
      message: "A connection can't use SSH and a cloud tunnel together.",
    };
  if (draft.auth && (draft.preConnect?.output === 'password' || draft.preConnect?.output === 'credentials'))
    return {
      reason: 'authConflict',
      field: 'auth',
      message: "Cloud sign-in replaces the password, so the pre-connect command can't output one.",
    };
  return null;
}

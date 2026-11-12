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

/**
 * `data.reason` of the INVALID_INPUT that `connections.save`, `connections.test` and `connections.open` reject a
 * conflict with. `authNeedsTls` (2.45.0): sign-in sends a token as the password, so it needs TLS.
 */
export type CloudConflictReason = 'tunnelConflict' | 'authConflict' | 'authNeedsTls';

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

/** The TLS modes cloud sign-in may use: a token is a password, so never `disable` or `prefer`'s plain fallback. */
const SIGN_IN_TLS = new Set(['require', 'verify-ca', 'verify-full']);

/**
 * The combination a connection may not have, or null, in this order: an SSH tunnel and a cloud tunnel together
 * (`tunnelConflict`); cloud sign-in together with a pre-connect command that outputs a password (`authConflict`, E14);
 * cloud sign-in without TLS, or Azure Entra ID below `verify-full`, whose token signs in to every server that identity
 * reaches (`authNeedsTls`, 2.45.0, on `ssl.mode`). The core and the mock check it in `connections.save`, `.test` and
 * `.open`, before anything else about the cloud fields, and reject INVALID_INPUT with `data: { reason, field }`.
 */
export function cloudConflict(draft: {
  ssh: unknown;
  sshServerId?: string | null | undefined;
  tunnel?: TunnelConfig | null | undefined;
  auth?: AuthConfig | null | undefined;
  preConnect?: { output: string } | null | undefined;
  ssl?: { mode: string } | undefined;
}): { reason: CloudConflictReason; field: 'tunnel' | 'auth' | 'ssl.mode'; message: string } | null {
  if (((draft.ssh !== null && draft.ssh !== undefined) || draft.sshServerId) && draft.tunnel)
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
  if (draft.auth && draft.ssl) {
    if (draft.auth.kind === 'azureEntra' && draft.ssl.mode !== 'verify-full')
      return {
        reason: 'authNeedsTls',
        field: 'ssl.mode',
        message: 'Azure Entra ID sign-in needs TLS mode verify-full.',
      };
    if (!SIGN_IN_TLS.has(draft.ssl.mode))
      return {
        reason: 'authNeedsTls',
        field: 'ssl.mode',
        message: 'Cloud sign-in sends a token as the password, so it needs TLS: choose require or stronger.',
      };
  }
  return null;
}

// WP 5.19 (2.45.0, 02 §5.av): the user's own cloud tools, and the pickers the connection form fills from them.

/** The programs a cloud tunnel or sign-in runs. The core finds each by absolute path (settings `connections.*Path`). */
export const CLOUD_TOOLS = ['aws', 'sessionManagerPlugin', 'kubectl', 'az'] as const;
export type CloudTool = (typeof CLOUD_TOOLS)[number];

/** Why a cloud tool failed, from its exit and output: the hint names the next action. */
export const CLOUD_FAILURE_REASONS = [
  'toolMissing',
  'signInExpired',
  'noCredentials',
  'profileMissing',
  'regionMissing',
  'denied',
  'targetNotFound',
  'targetUnreachable',
  'portInUse',
  'timeout',
  'exited',
  'badOutput',
] as const;
export type CloudFailureReason = (typeof CLOUD_FAILURE_REASONS)[number];

/** The `data` of a TOOL_NOT_FOUND or TOOL_FAILED from a cloud tunnel (`tunnel`) or a sign-in (`token`). */
export interface CloudFailureData {
  phase: 'tunnel' | 'token';
  tool: CloudTool;
  reason?: CloudFailureReason;
}

/** One cloud tool as the core found it. `configured`: the path comes from its setting. */
export interface CloudToolStatus {
  tool: CloudTool;
  path: string | null;
  version: string | null;
  configured: boolean;
  problem: 'missing' | 'notApproved' | 'outdated' | null;
}

/**
 * A kubeconfig context. `signIn`: the `exec` plugin its user runs to sign in (secret-named flags' values masked), which
 * the form shows before anything lists the context's namespaces.
 */
export interface KubeContext {
  name: string;
  cluster: string | null;
  namespace: string | null;
  current: boolean;
  signIn: { command: string; args: string[] } | null;
}

/** A pod or service a Kubernetes tunnel can forward to, with its ports. */
export interface KubeTarget {
  kind: 'pod' | 'service';
  name: string;
  ports: { port: number; name: string | null }[];
}

/**
 * One problem with a cloud field, in the `data: { reason: 'cloudField', problems }` of an INVALID_INPUT from
 * `connections.save`, `.test` or `.open` (documented, no schema). `field` is its path (`tunnel.namespace`).
 */
export interface CloudFieldProblem {
  field: string;
  reason: 'format' | 'optionLike' | 'engine' | 'missing';
}

const toolName = z.enum(CLOUD_TOOLS);

export const CloudFailureDataSchema = z.object({
  phase: z.enum(['tunnel', 'token']),
  tool: toolName,
  reason: z.enum(CLOUD_FAILURE_REASONS).optional(),
});

export const CloudToolStatusSchema = z.object({
  tool: toolName,
  path: z.string().max(4096).nullable(),
  version: z.string().max(100).nullable(),
  configured: z.boolean(),
  problem: z.enum(['missing', 'notApproved', 'outdated']).nullable(),
});

export const KubeContextSchema = z.object({
  name: z.string().max(253),
  cluster: z.string().max(253).nullable(),
  namespace: z.string().max(63).nullable(),
  current: z.boolean(),
  signIn: z.object({ command: z.string().max(4096), args: z.array(z.string().max(1024)).max(40) }).nullable(),
});

export const KubeTargetSchema = z.object({
  kind: z.enum(['pod', 'service']),
  name: z.string().max(253),
  ports: z.array(z.object({ port, name: z.string().max(63).nullable() })).max(64),
});

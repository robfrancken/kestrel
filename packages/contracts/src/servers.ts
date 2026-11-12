import { z } from 'zod';

import {
  EnvironmentTagSchema,
  SecretPolicySchema,
  SshAuthMethodSchema,
  SshHopSchema,
  type EnvironmentTag,
  type SecretPolicy,
  type SshAuthMethod,
  type SshHop,
} from './connections';

// Suite integration design §3.5 and §4.2: Servers, a shared suite-level record every applet uses. Secrets are
// stored in the keychain through main and never reach the renderer.

export interface Server {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  auth: SshAuthMethod;
  keyPath: string | null; // for 'key'
  jumpHosts: SshHop[]; // 0–4, so the target plus its jumps stays within the 5-hop limit
  environment: EnvironmentTag; // used by protection when the Server is used without a Project
  color: string | null; // '#RRGGBB'
  secretPolicy: SecretPolicy;
}

export type ServerDraft = Omit<Server, 'id'>;

export type ServerSecretKey = 'password' | 'passphrase' | `hopPassword:${number}` | `hopPassphrase:${number}`; // number = jump host index

export interface ServerTestResult {
  ok: true;
  roundTripMs: number;
  hops: number;
}

/**
 * Something that keeps a Server from being removed (`SERVER_IN_USE`'s `data.uses`): a Project environment linked to
 * it, or (2.56.0) a connection that tunnels through it (`ConnectionConfig.sshServerId`).
 */
export type ServerUse =
  | { kind: 'projectLink'; projectId: string; projectName: string; environmentKey: string }
  | { kind: 'connection'; connectionId: string; connectionName: string };

/** What locates a Server: its address and its route. Two records with the same are the same machine. */
export type ServerRoute = Pick<ServerDraft, 'host' | 'port' | 'jumpHosts'>;

/**
 * A Server's SSH route: its jump hosts, then the Server itself with its own login. `servers.open` and a connection
 * through the Server (`ConnectionConfig.sshServerId`, 2.55.0) both connect along it.
 */
export function serverHops(
  server: Pick<ServerDraft, 'host' | 'port' | 'user' | 'auth' | 'keyPath' | 'jumpHosts'>,
): SshHop[] {
  return [
    ...server.jumpHosts,
    {
      alias: null,
      host: server.host,
      port: server.port,
      // An empty user lets ~/.ssh/config or the OS user fill it in.
      user: server.user === '' ? null : server.user,
      auth: server.auth,
      keyFile: server.keyPath,
    },
  ];
}

const sameHop = (a: SshHop, b: SshHop): boolean =>
  a.alias === b.alias &&
  a.host?.toLowerCase() === b.host?.toLowerCase() &&
  a.port === b.port &&
  a.user === b.user;

/**
 * Deploy Phase 3 plan §3.6: true when two Server records reach the same machine (the host, case-insensitively, the
 * port, and each jump host's alias, host, port and user, in order), whatever user each logs in as. A deploy user's
 * record and the provisioning login's then share the environments linked to either.
 */
export function isSameMachine(a: ServerRoute, b: ServerRoute): boolean {
  return (
    a.host.toLowerCase() === b.host.toLowerCase() &&
    a.port === b.port &&
    a.jumpHosts.length === b.jumpHosts.length &&
    a.jumpHosts.every((hop, index) => sameHop(hop, b.jumpHosts[index]!))
  );
}

export const ServerDraftSchema = z.object({
  name: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  user: z.string(),
  auth: SshAuthMethodSchema,
  keyPath: z.string().nullable(),
  jumpHosts: z.array(SshHopSchema).max(4),
  environment: EnvironmentTagSchema,
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .nullable(),
  secretPolicy: SecretPolicySchema,
});

export const ServerSchema = z.object({ id: z.string(), ...ServerDraftSchema.shape });

export const ServerSecretKeySchema = z.union([
  z.literal('password'),
  z.literal('passphrase'),
  z.templateLiteral(['hopPassword:', z.number().int().nonnegative()]),
  z.templateLiteral(['hopPassphrase:', z.number().int().nonnegative()]),
]);

export const ServerTestResultSchema = z.object({
  ok: z.literal(true),
  roundTripMs: z.number(),
  hops: z.number().int().nonnegative(),
});

export const ServerUseSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('projectLink'),
    projectId: z.string(),
    projectName: z.string(),
    environmentKey: z.string(),
  }),
  z.object({ kind: z.literal('connection'), connectionId: z.string(), connectionName: z.string() }),
]);

/** `data` of a SERVER_IN_USE error. */
export const ServerInUseDataSchema = z.object({ uses: z.array(ServerUseSchema) });

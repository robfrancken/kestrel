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

/** Something that keeps a Server from being removed (`SERVER_IN_USE`'s `data.uses`). */
export interface ServerUse {
  kind: 'projectLink';
  projectId: string;
  projectName: string;
  environmentKey: string;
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

export const ServerUseSchema = z.object({
  kind: z.literal('projectLink'),
  projectId: z.string(),
  projectName: z.string(),
  environmentKey: z.string(),
});

/** `data` of a SERVER_IN_USE error. */
export const ServerInUseDataSchema = z.object({ uses: z.array(ServerUseSchema) });

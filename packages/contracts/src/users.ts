import { z } from 'zod';

import { ObjectRefSchema, type ObjectRef } from './objects';

// WP 4.1 for WP 5.11 (users and privileges). Changes go through `users.preview`, then `users.apply` under the `admin`
// safety origin. A password travels only inside an operation: previews, history and the console log show display
// text with it masked, and no result or error echoes it.

export const SECURITY_OPERATIONS_MAX = 200;
export const GRANTS_PER_OPERATION_MAX = 1000;
export const PRINCIPAL_NAME_MAX = 128;
export const PRINCIPAL_HOST_MAX = 255;
export const PRINCIPAL_PASSWORD_MAX = 1024;

type Attributes = Record<string, string | number | boolean | null>;

export interface DbPrincipal {
  name: string;
  host: string | null; // MySQL and MariaDB accounts are user@host
  kind: 'role' | 'user';
  canLogin: boolean;
  attributes: Attributes; // superuser, createdb, auth plugin, connection limits, …
  memberOf: { role: string; admin: boolean; inherit: boolean | null; set: boolean | null }[];
  passwordExpiresAt: string | null; // ISO 8601
  locked: boolean | null;
}

export interface PrivilegeGrant {
  principal: string;
  privilege: string; // the engine's word: 'SELECT', 'USAGE', 'ALL PRIVILEGES', …
  grantable: boolean;
  grantor: string | null;
  object:
    | { kind: 'global' | 'database' | 'schema'; name: string | null; pattern: string | null } // pattern: MySQL `db\_%`
    | { kind: 'object'; ref: ObjectRef };
}

export interface PrincipalDraft {
  name: string;
  host?: string | null;
  kind: 'role' | 'user';
  canLogin: boolean;
  attributes: Attributes;
  password?: string; // createPrincipal only; never echoed
}

export type SecurityOperation =
  | { kind: 'createPrincipal'; principal: PrincipalDraft }
  | { kind: 'alterPrincipal'; name: string; host?: string; patch: Partial<PrincipalDraft> }
  | { kind: 'dropPrincipal'; name: string; host?: string; reassignTo?: string; dropOwned?: boolean }
  | { kind: 'grant' | 'revoke'; grants: PrivilegeGrant[] }
  | {
      kind: 'grantRole' | 'revokeRole';
      role: string;
      member: string;
      admin?: boolean;
      inherit?: boolean;
      set?: boolean;
    }
  | { kind: 'setPassword'; name: string; host?: string; password: string } // never echoed
  | { kind: 'setConfig'; name: string; parameter: string; value: string | null }; // null resets it

const name = z.string().min(1).max(PRINCIPAL_NAME_MAX);
const host = z.string().max(PRINCIPAL_HOST_MAX);
const password = z.string().max(PRINCIPAL_PASSWORD_MAX);
const attributes = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));

export const DbPrincipalSchema = z.object({
  name: z.string(),
  host: z.string().nullable(),
  kind: z.enum(['role', 'user']),
  canLogin: z.boolean(),
  attributes,
  memberOf: z.array(
    z.object({
      role: z.string(),
      admin: z.boolean(),
      inherit: z.boolean().nullable(),
      set: z.boolean().nullable(),
    }),
  ),
  passwordExpiresAt: z.string().nullable(),
  locked: z.boolean().nullable(),
});

export const PrivilegeGrantSchema = z.object({
  principal: name,
  privilege: z.string().min(1).max(PRINCIPAL_NAME_MAX),
  grantable: z.boolean(),
  grantor: z.string().nullable(),
  object: z.union([
    z.object({
      kind: z.enum(['global', 'database', 'schema']),
      name: z.string().nullable(),
      pattern: z.string().nullable(),
    }),
    z.object({ kind: z.literal('object'), ref: ObjectRefSchema }),
  ]),
});

export const PrincipalDraftSchema = z.object({
  name,
  host: host.nullable().optional(),
  kind: z.enum(['role', 'user']),
  canLogin: z.boolean(),
  attributes,
  password: password.optional(),
});

export const SecurityOperationSchema = z.union([
  z.object({ kind: z.literal('createPrincipal'), principal: PrincipalDraftSchema }),
  z.object({
    kind: z.literal('alterPrincipal'),
    name,
    host: host.optional(),
    patch: PrincipalDraftSchema.partial(),
  }),
  z.object({
    kind: z.literal('dropPrincipal'),
    name,
    host: host.optional(),
    reassignTo: name.optional(),
    dropOwned: z.boolean().optional(),
  }),
  z.object({
    kind: z.enum(['grant', 'revoke']),
    grants: z.array(PrivilegeGrantSchema).min(1).max(GRANTS_PER_OPERATION_MAX),
  }),
  z.object({
    kind: z.enum(['grantRole', 'revokeRole']),
    role: name,
    member: name,
    admin: z.boolean().optional(),
    inherit: z.boolean().optional(),
    set: z.boolean().optional(),
  }),
  z.object({ kind: z.literal('setPassword'), name, host: host.optional(), password }),
  z.object({
    kind: z.literal('setConfig'),
    name,
    parameter: z.string().min(1).max(PRINCIPAL_NAME_MAX),
    value: z.string().nullable(),
  }),
]);

export const SecurityOperationsSchema = z.array(SecurityOperationSchema).min(1).max(SECURITY_OPERATIONS_MAX);

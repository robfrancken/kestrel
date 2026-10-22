import { z } from 'zod';

import { LIMITED_BY_MAX_LENGTH } from './activity';
import { boundedList, type BoundedList } from './bounded';
import { ObjectRefSchema, type ObjectRef } from './objects';
import { PRIVILEGE_PATTERN } from './security-capabilities';

// WP 4.1 for WP 5.11 (users and privileges). Changes go through `users.preview`, then `users.apply` under the `admin`
// safety origin. A password travels only inside an operation (set at creation or with setPassword): previews,
// confirmations, history, the console log and errors show display text with it masked, and no result echoes it. A
// failure part-way rejects with `data.executedStatements`, as structure.apply does.
//
// WP 5.11 PR 1 (plan §4, K2): the core marks the account the connection signs in as (`current`), says when the account
// can't list every account (`limitedBy`), lists a role's own settings (`config`), and numbers each previewed statement
// with its operation. Display text masks a password, a verifier or a hash as PASSWORD_MASK, which isn't SQL (Q12 (b)):
// a copied script fails instead of setting the password to the mask.
//
// Everything a dialect can't quote is checked here: privileges are keywords (PRIVILEGE_PATTERN), configuration
// parameters are dotted names (CONFIG_PARAMETER_PATTERN), and grant patterns are GRANT_OBJECT_PATTERN. Names and
// pattern parts go through `quoteIdentifier()`, passwords and values through `literal()`.

export const SECURITY_OPERATIONS_MAX = 200;
export const GRANTS_PER_OPERATION_MAX = 1000;
export const PRINCIPALS_MAX = 5000;
export const GRANTS_MAX = 20_000;
export const PRINCIPAL_NAME_MAX = 128;
export const PRINCIPAL_HOST_MAX = 255;
export const PRINCIPAL_PASSWORD_MAX = 1024;

/** How display text shows a password, a verifier or a hash: not SQL, so a copied script fails to run. */
export const PASSWORD_MASK = '<password>';
/** The settings `DbPrincipal.config` lists for one role. */
export const PRINCIPAL_CONFIG_MAX = 200;

/** A configuration parameter, dotted for an extension's (`search_path`, `pg_stat_statements.track`). */
export const CONFIG_PARAMETER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.]*$/;
/**
 * A grant pattern: `db` or `db.table`, each part `*` or a name of 1–64 characters with no `.` or NUL. The dialect
 * quotes each name with `quoteIdentifier()`; inside the quotes MySQL's `%` and `_` keep their wildcard meaning
 * (`shop\_%.*`).
 */
export const GRANT_OBJECT_PATTERN = /^(?:\*|[^.]{1,64})(?:\.(?:\*|[^.]{1,64}))?$/; // and no NUL: see the schema

type Attributes = Record<string, string | number | boolean | null>;

/**
 * A role or user. `host` tells MySQL and MariaDB accounts apart (`'bob'@'%'`, `'bob'@'localhost'`); absent = none.
 * On Postgres `{ name: 'public' }` is PUBLIC, every role: no role can be called `public`.
 */
export interface PrincipalRef {
  name: string;
  host?: string;
}

export interface DbPrincipal {
  name: string;
  host: string | null; // MySQL and MariaDB accounts are user@host
  kind: 'role' | 'user';
  canLogin: boolean;
  // Superuser, createdb, auth plugin, connection limits, … Never a password or its hash (`rolpassword`,
  // `authentication_string`, an md5 or SCRAM verifier): the conformance `principals` group checks.
  attributes: Attributes;
  memberOf: { role: string; admin: boolean; inherit: boolean | null; set: boolean | null }[];
  passwordExpiresAt: string | null; // ISO 8601
  locked: boolean | null;
  // WP 5.11 (K2): the account this connection signs in as (Postgres `session_user`, MySQL and MariaDB
  // `CURRENT_USER()`), set by the core; absent on the others.
  current?: boolean;
  // WP 5.11 (K2): the role's own settings for every database (`ALTER ROLE … SET`); per-database settings aren't listed.
  config?: { parameter: string; value: string }[];
}

/**
 * users.list's answer. `limitedBy` names the privilege the account lacks to list every account, as the engine names it
 * (`SELECT on mysql.user`); null when it lists them all.
 */
export interface DbPrincipalList extends BoundedList<DbPrincipal> {
  limitedBy?: string | null;
}

export interface PrivilegeGrant {
  principal: PrincipalRef;
  privilege: string; // PRIVILEGE_PATTERN: 'SELECT', 'USAGE', 'ALL PRIVILEGES', …
  grantable: boolean;
  grantor: string | null;
  // A `schema` grant with the pattern `*` is every object in that schema (Postgres `ALL TABLES IN SCHEMA`, and
  // `ALL SEQUENCES IN SCHEMA` for USAGE). `database` (WP 5.11, K2) is, for a schema-level grant, the database the
  // schema is in (Postgres); absent means the connection's default database.
  object:
    | {
        kind: 'global' | 'database' | 'schema';
        name: string | null;
        pattern: string | null; // GRANT_OBJECT_PATTERN
        database?: string | null;
      }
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

/**
 * In a `revoke`, a grant with `grantable: true` revokes only the grant option and keeps the privilege
 * (`REVOKE GRANT OPTION FOR`); with `grantable: false` it revokes the privilege, and its grant option with it.
 */
export type SecurityOperation =
  | { kind: 'createPrincipal'; principal: PrincipalDraft }
  | { kind: 'alterPrincipal'; name: string; host?: string; patch: Partial<Omit<PrincipalDraft, 'password'>> }
  | { kind: 'dropPrincipal'; name: string; host?: string; reassignTo?: string; dropOwned?: boolean }
  | { kind: 'grant' | 'revoke'; grants: PrivilegeGrant[] }
  | {
      kind: 'grantRole' | 'revokeRole';
      role: PrincipalRef;
      member: PrincipalRef;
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

export const PrincipalRefSchema = z.object({ name, host: host.optional() });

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
  current: z.boolean().optional(),
  config: z
    .array(
      z.object({
        parameter: z.string().max(PRINCIPAL_NAME_MAX).regex(CONFIG_PARAMETER_PATTERN),
        value: z.string(),
      }),
    )
    .max(PRINCIPAL_CONFIG_MAX)
    .optional(),
});

export const PrivilegeGrantSchema = z.object({
  principal: PrincipalRefSchema,
  privilege: z.string().max(PRINCIPAL_NAME_MAX).regex(PRIVILEGE_PATTERN),
  grantable: z.boolean(),
  grantor: z.string().nullable(),
  object: z.union([
    z.object({
      kind: z.enum(['global', 'database', 'schema']),
      name: z.string().nullable(),
      pattern: z
        .string()
        .regex(GRANT_OBJECT_PATTERN)
        .refine((pattern) => !pattern.includes('\u0000'), 'A grant pattern cannot contain a NUL character')
        .nullable(),
      database: z.string().nullable().optional(),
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
    patch: PrincipalDraftSchema.partial().omit({ password: true }),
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
    role: PrincipalRefSchema,
    member: PrincipalRefSchema,
    admin: z.boolean().optional(),
    inherit: z.boolean().optional(),
    set: z.boolean().optional(),
  }),
  z.object({ kind: z.literal('setPassword'), name, host: host.optional(), password }),
  z.object({
    kind: z.literal('setConfig'),
    name,
    parameter: z.string().max(PRINCIPAL_NAME_MAX).regex(CONFIG_PARAMETER_PATTERN),
    value: z.string().nullable(),
  }),
]);

export const SecurityOperationsSchema = z.array(SecurityOperationSchema).min(1).max(SECURITY_OPERATIONS_MAX);

export const DbPrincipalListSchema = boundedList(DbPrincipalSchema, PRINCIPALS_MAX).extend({
  limitedBy: z.string().max(LIMITED_BY_MAX_LENGTH).nullable().optional(),
});
export const PrivilegeGrantListSchema = boundedList(PrivilegeGrantSchema, GRANTS_MAX);

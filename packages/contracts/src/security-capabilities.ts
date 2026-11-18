import { z } from 'zod';

// WP 5.11 (plan §4, K3): what a driver can do with accounts and privileges, so the UI renders the attribute form, the
// privileges matrix and the templates, and the core judges which changes narrow an account, without either knowing
// the engine. A driver declares it in `DriverCapabilities.security` with the feature `securityDdl`, for the server it
// is connected to (`capabilitiesFor(server)`): Postgres 17 adds MAINTAIN, 16 the INHERIT and SET membership options.
//
// A leaf module, so drivers.ts can import it: users.ts imports objects.ts, which imports drivers.ts.

/** A privilege keyword or keywords: `SELECT`, `ALL PRIVILEGES`, `CREATE TEMPORARY TABLES`. */
export const PRIVILEGE_PATTERN = /^[A-Z][A-Z_]*( [A-Z][A-Z_]*)*$/;
/** An attribute key or a template id: `superuser`, `connectionLimit`, `readOnly`. The UI translates known ones. */
export const SECURITY_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

export const SECURITY_ATTRIBUTES_MAX = 64;
export const SECURITY_LEVELS_MAX = 16;
export const SECURITY_LEVEL_PRIVILEGES_MAX = 128;
export const SECURITY_TEMPLATES_MAX = 32;
export const SECURITY_TEMPLATE_GRANTS_MAX = 16;
export const SECURITY_CHOICES_MAX = 64;
/** Keys, labels, choices and ids. */
export const SECURITY_TEXT_MAX = 128;

export type PrincipalKind = 'role' | 'user';

/** One attribute an account can have, as the attribute form shows it. */
export interface PrincipalAttributeSpec {
  key: string; // the `DbPrincipal.attributes` / `PrincipalDraft.attributes` key (SECURITY_KEY_PATTERN)
  label: string; // English; the UI translates known keys
  kind: 'boolean' | 'integer' | 'timestamp' | 'select';
  principals: PrincipalKind[]; // which kinds of account have it
  choices?: string[]; // select: the values the dialect accepts
  min?: number; // integer
  max?: number; // integer
  // integer: the value that means no limit (-1 on Postgres, 0 on MySQL). Setting it widens an account; any other
  // value narrows it, as does a boolean set to false or a timestamp set at all.
  unlimited?: number;
}

/**
 * Where a privilege can be granted. `schemaObjects` is every object in a schema at once
 * (`{ kind: 'schema', name, pattern: '*' }`, Postgres `ALL TABLES IN SCHEMA`); `table`, `view` and `sequence` are
 * `{ kind: 'object', ref }` grants on one object of that kind.
 */
export type PrivilegeLevel =
  'global' | 'database' | 'schema' | 'schemaObjects' | 'table' | 'view' | 'sequence';

export interface PrivilegeLevelSpec {
  on: PrivilegeLevel;
  privileges: string[]; // PRIVILEGE_PATTERN, in the order the matrix shows them
}

/** A preset ("read-only app user") or an administrative bundle ("backup admin"), reviewed as exact SQL. */
export interface SecurityTemplateSpec {
  id: string; // SECURITY_KEY_PATTERN: 'readOnly', 'readWrite', 'migration', 'backupAdmin', …
  label: string; // English; the UI translates known ids
  scope: 'server' | 'database' | 'schema'; // what the user picks when applying it
  createsUser: boolean; // a preset makes a new login account; a bundle grants to an existing one
  grants: { on: Exclude<PrivilegeLevel, 'table' | 'view' | 'sequence'>; privileges: string[] }[];
}

export interface SecurityCapabilities {
  hosts: boolean; // accounts are user@host (MySQL, MariaDB)
  attributes: PrincipalAttributeSpec[];
  membership: { admin: boolean; inherit: boolean; set: boolean }; // the options grantRole takes
  config: boolean; // setConfig (Postgres ALTER ROLE … SET)
  dropOwned: boolean; // dropPrincipal's reassignTo and dropOwned (Postgres)
  privileges: PrivilegeLevelSpec[];
  templates: SecurityTemplateSpec[];
}

const text = z.string().max(SECURITY_TEXT_MAX);
const key = text.regex(SECURITY_KEY_PATTERN);
const privilege = text.regex(PRIVILEGE_PATTERN);
const privileges = z.array(privilege).min(1).max(SECURITY_LEVEL_PRIVILEGES_MAX);
const level = z.enum(['global', 'database', 'schema', 'schemaObjects', 'table', 'view', 'sequence']);

export const PrincipalAttributeSpecSchema = z.object({
  key,
  label: text,
  kind: z.enum(['boolean', 'integer', 'timestamp', 'select']),
  principals: z
    .array(z.enum(['role', 'user']))
    .min(1)
    .max(2),
  choices: z.array(text).max(SECURITY_CHOICES_MAX).optional(),
  min: z.number().int().optional(),
  max: z.number().int().optional(),
  unlimited: z.number().int().optional(),
});

export const PrivilegeLevelSpecSchema = z.object({ on: level, privileges });

export const SecurityTemplateSpecSchema = z.object({
  id: key,
  label: text,
  scope: z.enum(['server', 'database', 'schema']),
  createsUser: z.boolean(),
  grants: z
    .array(z.object({ on: level.exclude(['table', 'view', 'sequence']), privileges }))
    .min(1)
    .max(SECURITY_TEMPLATE_GRANTS_MAX),
});

export const SecurityCapabilitiesSchema = z.object({
  hosts: z.boolean(),
  attributes: z.array(PrincipalAttributeSpecSchema).max(SECURITY_ATTRIBUTES_MAX),
  membership: z.object({ admin: z.boolean(), inherit: z.boolean(), set: z.boolean() }),
  config: z.boolean(),
  dropOwned: z.boolean(),
  privileges: z.array(PrivilegeLevelSpecSchema).max(SECURITY_LEVELS_MAX),
  templates: z.array(SecurityTemplateSpecSchema).max(SECURITY_TEMPLATES_MAX),
});

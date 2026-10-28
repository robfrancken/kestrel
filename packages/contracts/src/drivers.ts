import { z } from 'zod';

import { SecurityCapabilitiesSchema, type SecurityCapabilities } from './security-capabilities';

// Spec 02 §2.2 (and EngineId from §2.1, kept here so driver types have no dependencies).

export type EngineId = 'postgres' | 'mysql' | 'mariadb' | 'sqlite' | (string & {}); // open for v2 drivers

export type ObjectKind =
  | 'database'
  | 'schema'
  | 'table'
  | 'partition'
  | 'view'
  | 'materializedView'
  | 'foreignTable'
  | 'function'
  | 'procedure'
  | 'trigger'
  | 'sequence'
  | 'type'
  | 'index';

/**
 * Optional driver abilities beyond spec 02 §7 (WP 4.1, for WPs 5.9–5.11). The UI can't see a driver's methods, so a
 * driver declares the ones it has here; the UI hides what isn't listed. The plan of a running statement needs
 * `processList` and `explainPlan`; `killProcess` is `Dialect.kill`.
 */
export const DRIVER_FEATURES = [
  'explainPlan',
  'explainAnalyze',
  'processList',
  'locks',
  'killProcess',
  'serverStatus',
  'serverVariables',
  'principals',
  'privileges',
  'securityDdl',
] as const;
export type DriverFeature = (typeof DRIVER_FEATURES)[number];

export interface DriverCapabilities {
  schemas: boolean; // Postgres true; MySQL/MariaDB/SQLite false
  multipleDatabases: boolean; // Postgres, MySQL true; SQLite false
  databaseSwitchInSession: boolean; // MySQL true (USE); Postgres false (new session per database)
  transactionalDdl: boolean; // Postgres, SQLite true; MySQL/MariaDB false
  returning: 'full' | 'insertDelete' | 'none'; // Postgres, SQLite ≥ 3.35 full; MariaDB ≥ 10.5 insertDelete; MySQL none
  cancel: boolean;
  explain: boolean;
  columnReorder: boolean; // MySQL/MariaDB AFTER/FIRST
  objectKinds: ObjectKind[]; // what the explorer shows for this engine
  backup: { kind: 'external'; dump: string[]; restore: string[] } | { kind: 'builtin' } | null;
  identifierMaxLength: number;
  features?: DriverFeature[]; // absent = none
  security?: SecurityCapabilities; // WP 5.11 (K3): declared with `securityDdl`; absent without it
  savepoints?: boolean; // WP 5.6 (2.40.0): absent = true; false (Redshift): the core never relies on a SAVEPOINT
}

export interface ConnectionFieldSpec {
  key: 'host' | 'port' | 'socketPath' | 'database' | 'user' | 'password' | 'file' | `options.${string}`;
  label: string; // English; the UI translates known keys
  kind: 'text' | 'number' | 'password' | 'file' | 'select' | 'boolean';
  required: boolean;
  group: 'main' | 'advanced';
  placeholder?: string;
  defaultValue?: string | number | boolean;
  choices?: { value: string; label: string }[];
  help?: string;
  fileMode?: 'open' | 'openOrCreate';
}

export interface DriverInfo {
  engine: EngineId;
  displayName: string;
  icon: string; // icon id; the app maps it to an SVG
  defaultPort: number | null;
  fields: ConnectionFieldSpec[];
  capabilities: DriverCapabilities; // version-independent defaults
  urlSchemes: string[]; // e.g. ['postgres', 'postgresql']
  fileExtensions: string[]; // e.g. ['sqlite', 'sqlite3', 'db', 'db3']
}

// An open string union: the schema checks "a non-empty string" and the type keeps the known ids for autocomplete.
export const EngineIdSchema: z.ZodType<EngineId> = z.string().min(1);

export const ObjectKindSchema = z.enum([
  'database',
  'schema',
  'table',
  'partition',
  'view',
  'materializedView',
  'foreignTable',
  'function',
  'procedure',
  'trigger',
  'sequence',
  'type',
  'index',
]);

export const DriverFeatureSchema = z.enum(DRIVER_FEATURES);

export const DriverCapabilitiesSchema = z.object({
  schemas: z.boolean(),
  multipleDatabases: z.boolean(),
  databaseSwitchInSession: z.boolean(),
  transactionalDdl: z.boolean(),
  returning: z.enum(['full', 'insertDelete', 'none']),
  cancel: z.boolean(),
  explain: z.boolean(),
  columnReorder: z.boolean(),
  objectKinds: z.array(ObjectKindSchema),
  backup: z
    .union([
      z.object({ kind: z.literal('external'), dump: z.array(z.string()), restore: z.array(z.string()) }),
      z.object({ kind: z.literal('builtin') }),
    ])
    .nullable(),
  identifierMaxLength: z.number().int().positive(),
  features: z.array(DriverFeatureSchema).optional(),
  security: SecurityCapabilitiesSchema.optional(),
  savepoints: z.boolean().optional(),
});

export const ConnectionFieldSpecSchema = z.object({
  key: z.union([
    z.enum(['host', 'port', 'socketPath', 'database', 'user', 'password', 'file']),
    z.templateLiteral(['options.', z.string()]),
  ]),
  label: z.string(),
  kind: z.enum(['text', 'number', 'password', 'file', 'select', 'boolean']),
  required: z.boolean(),
  group: z.enum(['main', 'advanced']),
  placeholder: z.string().optional(),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
  choices: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  help: z.string().optional(),
  fileMode: z.enum(['open', 'openOrCreate']).optional(),
});

export const DriverInfoSchema = z.object({
  engine: EngineIdSchema,
  displayName: z.string(),
  icon: z.string(),
  defaultPort: z.number().int().nullable(),
  fields: z.array(ConnectionFieldSpecSchema),
  capabilities: DriverCapabilitiesSchema,
  urlSchemes: z.array(z.string()),
  fileExtensions: z.array(z.string()),
});

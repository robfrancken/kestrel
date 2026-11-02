import { z } from 'zod';

import { SecurityCapabilitiesSchema, type SecurityCapabilities } from './security-capabilities';
import type { StructureOperation, TableChange } from './structure';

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

/**
 * WP 5.5 (2.46.0): every `TableChange` and `StructureOperation` kind, for a driver that takes only some of them
 * (`structureChanges`, `structureOperations`). They are the discriminators of `TableChangeSchema` and
 * `StructureOperationSchema`, listed here because structure.ts depends on this file; a test keeps them equal.
 */
export const STRUCTURE_CHANGE_KINDS = [
  'addColumn',
  'alterColumn',
  'dropColumn',
  'renameColumn',
  'addIndex',
  'dropIndex',
  'addForeignKey',
  'dropForeignKey',
  'addCheck',
  'dropCheck',
  'addUnique',
  'dropUnique',
  'setPrimaryKey',
  'setComment',
] as const satisfies readonly TableChange['kind'][];
export const STRUCTURE_OPERATION_KINDS = [
  'createTable',
  'alterTable',
  'dropObject',
  'truncateTable',
  'renameObject',
  'createSchema',
  'createDatabase',
] as const satisfies readonly StructureOperation['kind'][];

/**
 * WP 5.5 (2.46.0): the parts of a column an `alterColumn` may change, for a driver that can change only some. With
 * `alterColumnParts`, any other change to a column (its name, `autoIncrement`, `collation`) is refused too.
 */
export const ALTER_COLUMN_PARTS = ['type', 'nullable', 'default', 'comment'] as const;
export type AlterColumnPart = (typeof ALTER_COLUMN_PARTS)[number];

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
  // WP 5.5 (2.46.0), each absent for "everything", as before (ClickHouse sets them all):
  // absent = true; false: no BEGIN, COMMIT or ROLLBACK; the core refuses what needs one. It overrides transactionalDdl
  // and savepoints: without transactions, neither DDL nor savepoints run in one, whatever those say.
  transactions?: boolean;
  rowEdits?: boolean; // absent = true; false: table pages and results are never editable ('asyncMutations')
  structureChanges?: TableChange['kind'][]; // absent = every kind; the structure editor offers only these
  structureOperations?: StructureOperation['kind'][]; // absent = every kind
  // absent = every part; what an alterColumn may change. When present, every other ColumnDefinition field (the name,
  // autoIncrement, collation) must not change either: a rename is renameColumn.
  alterColumnParts?: AlterColumnPart[];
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

/**
 * Engine ids an external driver may never claim (WP 5.1, 2.44.0): the built-in engines and the ones planned for v2.
 * Discovery also refuses an id, URL scheme or file extension a built-in driver serves.
 */
export const RESERVED_ENGINE_IDS = [
  'postgres',
  'mysql',
  'mariadb',
  'sqlite',
  'sqlserver',
  'duckdb',
  'clickhouse',
  'cockroachdb',
  'redshift',
  'libsql',
] as const;

/** An external driver's id and each engine id it serves: lower case, 2–32 characters (WP 5.1). */
export const EXTERNAL_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

/**
 * Why a listed driver can't be used (WP 5.1): it speaks another protocol major, ships no binary for this platform,
 * its files fail the integrity checks (checksum, location, owner or permissions), or its process failed the handshake.
 */
/** WP 5.2 (2.48.0): `untrusted` (no install record, or one whose key was revoked) and `revoked` (the registry withdrew it). */
export const DRIVER_UNAVAILABLE_REASONS = [
  'protocol',
  'platform',
  'integrity',
  'handshake',
  'untrusted',
  'revoked',
] as const;
export type DriverUnavailableReason = (typeof DRIVER_UNAVAILABLE_REASONS)[number];

export interface DriverInfo {
  engine: EngineId;
  displayName: string;
  icon: string; // icon id; the app maps it to an SVG
  defaultPort: number | null;
  fields: ConnectionFieldSpec[];
  capabilities: DriverCapabilities; // version-independent defaults
  urlSchemes: string[]; // e.g. ['postgres', 'postgresql']
  fileExtensions: string[]; // e.g. ['sqlite', 'sqlite3', 'db', 'db3']
  /** WP 5.1 (2.44.0): the driver from outside {brand} that serves this engine; absent for a built-in driver. */
  external?: { driverId: string; version: string };
  /** WP 5.1 (2.44.0): why the engine can't be connected now, in words for the user; absent when it can. */
  unavailable?: { reason: DriverUnavailableReason; message: string };
}

// An open string union: the schema checks "a non-empty string" and the type keeps the known ids for autocomplete.
export const EngineIdSchema: z.ZodType<EngineId> = z.string().min(1);

/** EXTERNAL_ID_PATTERN, and not a reserved engine id. */
export const ExternalIdSchema: z.ZodType<string> = z
  .string()
  .regex(EXTERNAL_ID_PATTERN)
  .refine((id) => !(RESERVED_ENGINE_IDS as readonly string[]).includes(id), 'This engine id is reserved');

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
  transactions: z.boolean().optional(),
  rowEdits: z.boolean().optional(),
  structureChanges: z.array(z.enum(STRUCTURE_CHANGE_KINDS)).optional(),
  structureOperations: z.array(z.enum(STRUCTURE_OPERATION_KINDS)).optional(),
  alterColumnParts: z.array(z.enum(ALTER_COLUMN_PARTS)).optional(),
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
  external: z.object({ driverId: z.string(), version: z.string() }).optional(),
  unavailable: z.object({ reason: z.enum(DRIVER_UNAVAILABLE_REASONS), message: z.string() }).optional(),
});

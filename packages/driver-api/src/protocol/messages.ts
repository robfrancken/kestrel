import {
  CellValueSchema,
  ColumnMetaSchema,
  CompletionSchemaSchema,
  DataTypeSpecSchema,
  DbPrincipalSchema,
  ExplainPlanSchema,
  ExternalIdSchema,
  FilterGroupSchema,
  ObjectKindSchema,
  ObjectRefSchema,
  PrincipalRefSchema,
  PrivilegeGrantSchema,
  RowChangeSchema,
  SchemaInfoSchema,
  SchemaNodeSchema,
  ServerLockSchema,
  ServerProcessSchema,
  ServerStatusSchema,
  ServerVariableSchema,
  SortSpecSchema,
  SslConfigSchema,
  StructureOperationSchema,
  TableStructureSchema,
  type CellValue,
} from '@suite/contracts';
import { z } from 'zod';

import { MAX_ARRAY_DEPTH, MAX_COLUMNS } from './limits';
import { ExternalCapabilitiesSchema } from './manifest';
import { DialectProfileSchema } from './profile';
import { PROTOCOL_VERSION_PATTERN } from './version';

// Protocol 1.0's messages (WP 5.1 §3.3.2, §3.3.3): JSON-RPC 2.0, the host's requests and both sides' notifications.
// Each side parses every message it receives with these schemas before it uses anything in it; rows go through the
// hand-written `parseRows` instead, because zod over a million rows is too slow.

const JsonRpcIdSchema = z.union([z.number().int(), z.string().max(64)]);

export const JsonRpcRequestSchema = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: JsonRpcIdSchema,
  method: z.string().max(64),
  params: z.unknown(),
});

const present = z.unknown().refine((value) => value !== undefined);

/** A result or an error. The error's shape is `fromJsonRpcError`'s to check: a malformed one is INTERNAL. */
export const JsonRpcResponseSchema = z.union([
  z.strictObject({ jsonrpc: z.literal('2.0'), id: JsonRpcIdSchema, result: present }),
  z.strictObject({ jsonrpc: z.literal('2.0'), id: JsonRpcIdSchema, error: present }),
]);

export const JsonRpcNotificationSchema = z.strictObject({
  jsonrpc: z.literal('2.0'),
  method: z.string().max(64),
  params: z.unknown(),
});

/** A driver's own id for a session. */
const SessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** The host's id for an execution (`x<n>`), so a driver can't name another one. */
const ExecutionIdSchema = z.string().regex(/^x\d{1,15}$/);
const ProtocolVersionSchema = z.string().regex(PROTOCOL_VERSION_PATTERN);
const Empty = z.object({});
const session = { sessionId: SessionIdSchema };
const ScopeSchema = z.object({ database: z.string().nullable(), schema: z.string().nullable() });

/** `ServerInfo` from a driver. `managed` isn't part of protocol 1.0: it only selects built-in kill statements. */
export const ServerInfoSchema = z.object({
  version: z.string().max(256),
  versionNumber: z.number().int().nonnegative().nullable(),
  flavor: z.string().max(64).nullable(),
});

/** `ConnectParams` on the wire: no socket factory or fetch, and `upstream`, the configured host behind a relay. */
export const WireConnectParamsSchema = z.object({
  host: z.string().nullable(),
  port: z.number().int().min(1).max(65535).nullable(),
  socketPath: z.string().nullable(),
  user: z.string().nullable(),
  password: z.string().nullable(),
  database: z.string().nullable(),
  file: z.string().nullable(),
  ssl: z.object({
    mode: SslConfigSchema.shape.mode,
    ca: z.string().nullable(),
    cert: z.string().nullable(),
    key: z.string().nullable(),
    servername: z.string().nullable(),
  }),
  options: z.record(z.string(), z.string()),
  readOnly: z.boolean(),
  applicationName: z.string(),
  connectTimeoutMs: z.number().int().positive(),
  statementTimeoutMs: z.number().int().positive().nullable(),
  upstream: z.object({ host: z.string(), port: z.number().int().min(1).max(65535) }).nullable(),
});
export type WireConnectParams = z.infer<typeof WireConnectParamsSchema>;

export const IntrospectionStatementSchema = z.object({
  sql: z.string(),
  startedAt: z.string().max(64),
  durationMs: z.number().nonnegative(),
  status: z.enum(['ok', 'error', 'cancelled']),
  rowCount: z.number().int().nonnegative().nullable(),
  error: z.string().nullable(),
});

const ExecuteResultSchema = z.object({
  returnedRows: z.boolean(),
  rowsAffected: z.number().int().nonnegative().nullable(),
  command: z.string().max(64).nullable(),
  lastInsertId: z.string().max(64).nullable(),
});

const SelectQuerySchema = z.object({
  ref: ObjectRefSchema,
  columns: z.array(z.string()).nullable(),
  filters: FilterGroupSchema.nullable(),
  sort: z.array(SortSpecSchema),
  limit: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
});

const builder = { engine: ExternalIdSchema, server: ServerInfoSchema.nullable() };
const method = <P extends z.ZodType, R extends z.ZodType>(params: P, result: R) => ({ params, result });

/** Every request the host sends, with its params and its result. */
export const PROTOCOL_METHODS = {
  initialize: method(
    z.object({ protocol: ProtocolVersionSchema, maxMessageBytes: z.number().int().positive() }),
    z.object({
      protocol: ProtocolVersionSchema,
      driver: z.object({ name: z.string().max(256), version: z.string().max(256) }),
      engines: z
        .array(z.object({ id: ExternalIdSchema, bulkTables: z.boolean() }))
        .min(1)
        .max(8),
    }),
  ),
  shutdown: method(Empty, Empty),
  'session.open': method(
    z.object({ engine: ExternalIdSchema, params: WireConnectParamsSchema }),
    z.object({
      sessionId: SessionIdSchema,
      server: ServerInfoSchema,
      backendId: z.string().max(64).nullable(),
      capabilities: ExternalCapabilitiesSchema,
      profile: DialectProfileSchema.optional(),
    }),
  ),
  'session.execute': method(
    z.object({
      ...session,
      executionId: ExecutionIdSchema,
      sql: z.string(),
      batchSize: z.number().int().positive(),
      params: z.array(CellValueSchema).optional(),
    }),
    z.object({ result: ExecuteResultSchema, transaction: z.enum(['idle', 'active', 'failed', 'unknown']) }),
  ),
  'session.cancel': method(z.object(session), Empty),
  'session.currentDatabase': method(z.object(session), z.object({ name: z.string().nullable() })),
  'session.currentSchema': method(z.object(session), z.object({ name: z.string().nullable() })),
  'session.useDatabase': method(z.object({ ...session, name: z.string() }), Empty),
  'session.setSchema': method(z.object({ ...session, name: z.string() }), Empty),
  'session.close': method(z.object(session), Empty),
  'introspect.databases': method(z.object(session), z.array(z.string())),
  'introspect.schemas': method(
    z.object({ ...session, database: z.string().nullable() }),
    z.array(SchemaInfoSchema),
  ),
  'introspect.objects': method(
    z.object({ ...session, scope: ScopeSchema, kinds: z.array(ObjectKindSchema).optional() }),
    z.array(SchemaNodeSchema),
  ),
  'introspect.table': method(z.object({ ...session, ref: ObjectRefSchema }), TableStructureSchema),
  'introspect.tables': method(z.object({ ...session, scope: ScopeSchema }), z.array(TableStructureSchema)),
  'introspect.ddl': method(z.object({ ...session, ref: ObjectRefSchema }), z.string()),
  'introspect.completion': method(z.object({ ...session, scope: ScopeSchema }), CompletionSchemaSchema),
  'introspect.types': method(
    z.object({ ...session, database: z.string().nullable() }),
    z.array(DataTypeSpecSchema),
  ),
  'introspect.estimateCount': method(
    z.object({ ...session, ref: ObjectRefSchema }),
    z.number().int().nonnegative().nullable(),
  ),
  'admin.explainPlan': method(
    z.object({ ...session, sql: z.string(), analyze: z.boolean() }),
    ExplainPlanSchema,
  ),
  'admin.processList': method(z.object(session), z.array(ServerProcessSchema)),
  'admin.locks': method(z.object(session), z.array(ServerLockSchema)),
  'admin.serverStatus': method(z.object(session), ServerStatusSchema),
  'admin.serverVariables': method(
    z.object({ ...session, kind: z.enum(['variables', 'status']) }),
    z.array(ServerVariableSchema),
  ),
  'admin.principals': method(z.object(session), z.array(DbPrincipalSchema)),
  'admin.currentAccount': method(
    z.object(session),
    z.object({ principal: PrincipalRefSchema, limitedBy: z.string().nullable() }),
  ),
  'admin.privileges': method(
    z.object({
      ...session,
      scope: z.object({ principal: PrincipalRefSchema.optional(), object: ObjectRefSchema.optional() }),
    }),
    z.array(PrivilegeGrantSchema),
  ),
  'dialect.select': method(z.object({ ...builder, query: SelectQuerySchema }), z.object({ sql: z.string() })),
  'dialect.count': method(
    z.object({
      ...builder,
      query: z.object({ ref: ObjectRefSchema, filters: FilterGroupSchema.nullable() }),
    }),
    z.object({ sql: z.string() }),
  ),
  'dialect.rowChanges': method(
    z.object({
      ...builder,
      input: z.object({
        ref: ObjectRefSchema,
        structure: TableStructureSchema,
        keyColumns: z.array(z.string()),
        changes: z.array(RowChangeSchema),
        returning: z.boolean(),
      }),
    }),
    z.object({ statements: z.array(z.string()) }),
  ),
  'dialect.structure': method(
    z.object({ ...builder, op: StructureOperationSchema, current: TableStructureSchema.nullable() }),
    z.object({ statements: z.array(z.string()), warnings: z.array(z.string()), transactional: z.boolean() }),
  ),
} as const;
export type ProtocolMethod = keyof typeof PROTOCOL_METHODS;

/** Notifications from the driver. `rows.batch`'s rows are checked by `parseRows`, against the columns sent. */
export const DRIVER_NOTIFICATIONS = {
  'rows.columns': z.object({
    executionId: ExecutionIdSchema,
    columns: z.array(ColumnMetaSchema).max(MAX_COLUMNS),
  }),
  'rows.batch': z.object({ executionId: ExecutionIdSchema, rows: z.unknown() }),
  'session.notice': z.object({ executionId: ExecutionIdSchema, message: z.string() }),
  'session.lost': z.object({ ...session, message: z.string().optional() }),
  /** `requestId` is the pending `introspect.*` or `admin.*` request's id. */
  'introspect.statement': z.object({ requestId: JsonRpcIdSchema, statement: IntrospectionStatementSchema }),
} as const;
export type DriverNotification = keyof typeof DRIVER_NOTIFICATIONS;

/** Notifications from the host. */
export const HOST_NOTIFICATIONS = {
  initialized: Empty,
  'rows.credit': z.object({ executionId: ExecutionIdSchema, batches: z.literal(1) }),
  exit: Empty,
} as const;
export type HostNotification = keyof typeof HOST_NOTIFICATIONS;

const has = (value: object, key: string): boolean => Object.hasOwn(value, key);
const isText = (value: unknown): boolean => typeof value === 'string';
const HEX = /^(?:[0-9a-fA-F]{2})*$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const isHex = (value: unknown): boolean => typeof value === 'string' && HEX.test(value);
const isBase64 = (value: unknown): boolean =>
  typeof value === 'string' && value.length % 4 === 0 && BASE64.test(value);

/** Whether `cell` is a tagged value with exactly its kind's keys. Never `large`: the core makes those. */
function isTagged(cell: Record<string, unknown>, depth: number): boolean {
  const keys = Object.keys(cell).length;
  switch (cell['$t']) {
    case 'bigint':
    case 'decimal':
    case 'date':
    case 'time':
    case 'interval':
    case 'json':
      return keys === 2 && isText(cell['v']);
    case 'timestamp':
      return keys === 3 && isText(cell['v']) && typeof cell['tz'] === 'boolean';
    case 'binary':
      return (
        keys === 3 &&
        Number.isSafeInteger(cell['size']) &&
        (cell['size'] as number) >= 0 &&
        isHex(cell['hex'])
      );
    case 'bytes':
      return keys === 2 && isBase64(cell['base64']);
    case 'other':
      return keys === 3 && isText(cell['v']) && isText(cell['typeName']);
    case 'array': {
      const items = cell['v'];
      return (
        keys === 2 &&
        depth < MAX_ARRAY_DEPTH &&
        Array.isArray(items) &&
        items.every((item) => isCell(item, depth + 1))
      );
    }
    default:
      return false;
  }
}

/** `depth` counts the `array` values around the cell. */
function isCell(cell: unknown, depth: number): boolean {
  if (cell === null || typeof cell === 'boolean' || typeof cell === 'string') return true;
  if (typeof cell === 'number') return Number.isFinite(cell);
  if (typeof cell !== 'object' || Array.isArray(cell)) return false;
  return has(cell, '$t') && isTagged(cell as Record<string, unknown>, depth);
}

/**
 * A `rows.batch`'s rows, checked: an array of rows of exactly `columnCount` cells, each a CellValue (primitives,
 * finite numbers, tagged values with exactly their kind's keys, never `large`, arrays nested at most 8 deep). Null
 * when anything doesn't match. Never throws.
 */
export function parseRows(value: unknown, columnCount: number): CellValue[][] | null {
  if (!Array.isArray(value)) return null;
  for (const row of value as unknown[])
    if (!Array.isArray(row) || row.length !== columnCount || !row.every((cell) => isCell(cell, 0)))
      return null;
  return value as CellValue[][];
}

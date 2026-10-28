import { z } from 'zod';

import { DeployRunSummarySchema } from './applets/deploy/runs';
import { FindingIdSchema } from './applets/review/findings';
import { CAPTURED_REQUEST_ID_PATTERN, CapturedRequestPageSchema, CapturedRequestSchema } from './capture';
import { event, method, NoParams, type ParamsOf, type ResultOf } from './catalog';
import { EnvironmentTagSchema } from './connections';
import { EngineIdSchema } from './drivers';
import { McpAgentNameSchema, McpToolSchema } from './mcp';
import { LocalAbsolutePathSchema } from './paths';
import { RowsDiffSchema } from './snapshots';

// WP 5.18 (2.39.0, 02 §5.ap; plan §3.1–§3.5 and §5.2): the bridge between the core and `suite-mcp`, over a local
// socket or named pipe. A catalog of its own, outside CORE_METHODS: no window can call it, and a bridge client can call
// nothing else. Every result is built from allow-listed fields; none carries a secret.

/** A 32-byte nonce or an HMAC-SHA256 proof, base64url without padding. */
const Base64Url32Schema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const MCP_SQL_MAX = 100 * 1024;
export const MCP_ROWS_MAX = 5000;
export const MCP_TEXT_MAX = 64 * 1024;
export const MCP_TABLES_PER_SCHEMA_MAX = 500;
export const MCP_FINDINGS_PAGE_MAX = 50;
export const MCP_FINDING_REQUESTS_MAX = 20;
export const MCP_SCREENSHOT_MAX_BYTES = 1024 * 1024;
export const MCP_REQUESTS_PAGE_MAX = 50;
export const MCP_DEPLOYS_MAX = 20;

const count = z.number().int().nonnegative();
const name = z.string().min(1).max(256);
const connectionId = z.string().min(1).max(256);
const target = { connectionId, database: name.optional() };
const sql = z.string().min(1).max(MCP_SQL_MAX);
const instant = z.iso.datetime({ offset: true });
const projectRef = z.object({ id: z.string(), name: z.string() }).nullable();

/** A result cell as JSON: binary values travel as their size only. */
export const McpCellSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.strictObject({ binary: count }),
]);
export type McpCell = z.infer<typeof McpCellSchema>;

/** A connection an agent can see: no host, port, user or database URL. */
export const McpConnectionSchema = z.object({
  id: connectionId,
  name: z.string(),
  engine: EngineIdSchema,
  environment: z.object({
    tag: EnvironmentTagSchema,
    key: z.string().nullable(),
    name: z.string().nullable(),
  }),
  project: projectRef,
  writes: z.boolean(),
});
export type McpConnection = z.infer<typeof McpConnectionSchema>;

export const McpSchemasSchema = z.object({
  databases: z.array(
    z.object({
      name: z.string(),
      schemas: z.array(
        z.object({
          name: z.string().nullable(),
          tables: z.array(z.string()).max(MCP_TABLES_PER_SCHEMA_MAX),
        }),
      ),
    }),
  ),
  omitted: count,
});

const columnsRef = z.array(z.string());
/** A table's structure, field by field: no DDL text and no statistics. */
export const McpTableSchema = z.object({
  database: z.string().nullable(),
  schema: z.string().nullable(),
  name: z.string(),
  comment: z.string().nullable(),
  columns: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      nullable: z.boolean(),
      default: z.string().nullable(),
      comment: z.string().nullable(),
    }),
  ),
  primaryKey: columnsRef,
  indexes: z.array(z.object({ name: z.string(), columns: columnsRef, unique: z.boolean() })),
  foreignKeys: z.array(
    z.object({
      name: z.string().nullable(),
      columns: columnsRef,
      references: z.object({ schema: z.string().nullable(), table: z.string(), columns: columnsRef }),
    }),
  ),
  referencedBy: z.array(z.object({ schema: z.string().nullable(), table: z.string(), columns: columnsRef })),
  checks: z.array(z.object({ name: z.string().nullable(), expression: z.string() })),
});
export type McpTable = z.infer<typeof McpTableSchema>;

/** Rows as JSON, with what the caps cut: rows past the limit, bytes past 1 MiB, and how many cells were shortened. */
export const McpRowsSchema = z.object({
  columns: z.array(z.object({ name: z.string(), type: z.string().nullable() })),
  rows: z.array(z.array(McpCellSchema)).max(MCP_ROWS_MAX),
  truncated: z.object({ rows: z.boolean(), bytes: z.boolean(), cells: count }),
  ms: count,
});
export type McpRows = z.infer<typeof McpRowsSchema>;

const McpTextSchema = z.object({ text: z.string().max(MCP_TEXT_MAX), truncated: z.boolean() });

const pull = z.object({ number: z.number().int().positive(), title: z.string() });
export const McpFindingSummarySchema = z.object({
  id: FindingIdSchema,
  title: z.string(),
  pull,
  step: z.object({ title: z.string() }).nullable(),
  sha: z.string(),
  url: z.string().nullable(),
  createdAt: instant,
  counts: z.object({ requests: count, diffTables: count }),
  posted: z.boolean(),
});
export type McpFindingSummary = z.infer<typeof McpFindingSummarySchema>;

export const MCP_FINDING_PARTS = ['requests', 'diff', 'screenshot'] as const;

/** A finding with what `include` asked for; a part not asked for, or not there, is null. */
export const McpFindingSchema = z.object({
  finding: McpFindingSummarySchema.omit({ counts: true, posted: true }).extend({ description: z.string() }),
  requests: z.array(CapturedRequestSchema).max(MCP_FINDING_REQUESTS_MAX).nullable(),
  requestsOmitted: count,
  diff: RowsDiffSchema.nullable(),
  screenshot: z
    .object({
      mime: z.enum(['image/png', 'image/jpeg']),
      base64: z.string().max(Math.ceil(MCP_SCREENSHOT_MAX_BYTES / 3) * 4),
    })
    .nullable(),
});
export type McpFinding = z.infer<typeof McpFindingSchema>;

/** A deploy as the local store keeps it: no Server path, no logs (plan §3.5.3). */
export const McpDeploySchema = DeployRunSummarySchema.pick({
  deployId: true,
  environmentKey: true,
  kind: true,
  state: true,
  branch: true,
  sha: true,
  commitSubject: true,
  startedAt: true,
  finishedAt: true,
  failedStep: true,
  revertedTo: true,
  serverCount: true,
  partial: true,
});
export type McpDeploy = z.infer<typeof McpDeploySchema>;

export const MCP_BRIDGE_METHODS = {
  // Plan §3.1.2: each side proves it holds the token, and the token never crosses the socket. The client sends a nonce;
  // the server answers with its own and HMAC(token, "server" ‖ Nc ‖ Ns); the client checks it before sending anything
  // else, then proves itself with HMAC(token, "client" ‖ Nc ‖ Ns), its name and its folder.
  'bridge.hello': method(
    z.strictObject({ nonce: Base64Url32Schema }),
    z.object({ nonce: Base64Url32Schema, proof: Base64Url32Schema }),
    '5.18',
  ),
  'bridge.prove': method(
    z.strictObject({
      proof: Base64Url32Schema,
      client: z.strictObject({ name: McpAgentNameSchema, version: z.string().max(64).nullable() }),
      root: LocalAbsolutePathSchema.max(4096).nullable(),
    }),
    z.object({ project: projectRef, tools: z.array(McpToolSchema) }),
    '5.18',
  ),
  'bridge.connections': method(NoParams, z.array(McpConnectionSchema), '5.18'),
  'bridge.schemas': method(z.strictObject({ connectionId }), McpSchemasSchema, '5.18'),
  'bridge.describeTable': method(
    z.strictObject({ ...target, schema: name.optional(), table: name }),
    McpTableSchema,
    '5.18',
  ),
  'bridge.runQuery': method(
    z.strictObject({ ...target, sql, maxRows: z.number().int().min(1).max(MCP_ROWS_MAX).optional() }),
    McpRowsSchema,
    '5.18',
  ),
  'bridge.runWrite': method(
    z.strictObject({ ...target, sql }),
    z.object({ rowsAffected: count.nullable(), ms: count }),
    '5.18',
  ),
  'bridge.explain': method(z.strictObject({ ...target, sql }), McpTextSchema, '5.18'),
  'bridge.schemaSummary': method(z.strictObject({ connectionId }), McpTextSchema, '5.18'),
  'bridge.findings.list': method(
    z.strictObject({
      pull: z.number().int().positive().optional(),
      limit: z.number().int().min(1).max(MCP_FINDINGS_PAGE_MAX).optional(),
    }),
    z.array(McpFindingSummarySchema).max(MCP_FINDINGS_PAGE_MAX),
    '5.18',
  ),
  'bridge.findings.get': method(
    z.strictObject({
      findingId: FindingIdSchema,
      include: z.array(z.enum(MCP_FINDING_PARTS)).max(MCP_FINDING_PARTS.length).optional(),
    }),
    McpFindingSchema,
    '5.18',
  ),
  'bridge.requests.list': method(
    z.strictObject({
      siteId: z.string().min(1).max(64).optional(),
      status: z.enum(['error', 'ok']).optional(),
      limit: z.number().int().min(1).max(MCP_REQUESTS_PAGE_MAX).optional(),
      cursor: z.string().min(1).max(256).optional(),
    }),
    CapturedRequestPageSchema,
    '5.18',
  ),
  'bridge.requests.get': method(
    z.strictObject({ requestId: z.string().regex(CAPTURED_REQUEST_ID_PATTERN) }),
    CapturedRequestSchema,
    '5.18',
  ),
  'bridge.deploys.list': method(
    z.strictObject({
      environmentKey: z.string().min(1).max(64).optional(),
      limit: z.number().int().min(1).max(MCP_DEPLOYS_MAX).optional(),
    }),
    z.array(McpDeploySchema).max(MCP_DEPLOYS_MAX),
    '5.18',
  ),
} as const;

/** The tools available now changed (access, sources or the Project's links): `suite-mcp` tells its client. */
export const MCP_BRIDGE_EVENTS = {
  'bridge.changed': event(z.object({ tools: z.array(McpToolSchema) }), 'broadcast'),
} as const;

export type McpBridgeMethodName = keyof typeof MCP_BRIDGE_METHODS;
export type McpBridgeMethods = {
  [M in McpBridgeMethodName]: {
    params: ParamsOf<typeof MCP_BRIDGE_METHODS, M>;
    result: ResultOf<typeof MCP_BRIDGE_METHODS, M>;
  };
};

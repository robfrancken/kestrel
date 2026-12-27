import { z } from 'zod';

import { DeployRunSummarySchema } from './applets/deploy/runs';
import { MonitorAlertSchema, MonitorAlertStateSchema } from './applets/monitor/alerts';
import {
  MONITOR_ERROR_SORTS,
  MonitorErrorGroupSummarySchema,
  MonitorErrorStatusSchema,
} from './applets/monitor/error-groups';
import {
  MonitorLogEntrySchema,
  MonitorLogFilterSchema,
  MonitorLogKindSchema,
  MonitorLogLevelSchema,
} from './applets/monitor/logs';
import {
  MONITOR_LINKS_MAX,
  MonitoredServerSchema,
  MonitorIdSchema,
  MonitorNameSchema,
} from './applets/monitor/servers';
import { FindingIdSchema } from './applets/review/findings';
import { CAPTURED_REQUEST_ID_PATTERN, CapturedRequestPageSchema, CapturedRequestSchema } from './capture';
import { event, method, NoParams, type ParamsOf, type ResultOf } from './catalog';
import { EnvironmentTagSchema } from './connections';
import { EngineIdSchema } from './drivers';
import {
  CONNECTION_PROPOSAL_TEXT_MAX,
  CONNECTION_PROPOSAL_URL_MAX,
  ConnectionProposalIdSchema,
} from './env-connection';
import {
  MCP_TOOLS,
  McpAgentNameSchema,
  McpConnectionIdSchema,
  McpInstantSchema,
  McpProjectRefSchema,
  McpToolSchema,
} from './mcp';
import { LocalAbsolutePathSchema } from './paths';
import { EnvironmentKeySchema } from './projects';
import { RowsDiffSchema } from './snapshots';
import { hasControl } from './text';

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
/** Server observability (2.68.0): the monitor tools' pages. */
export const MCP_MONITOR_SERVERS_MAX = 50;
export const MCP_MONITOR_ALERTS_MAX = 50;
export const MCP_MONITOR_ERROR_GROUPS_MAX = 50;
export const MCP_MONITOR_LOGS_MAX = 100;
/** A cell's text is cut at this many characters (plan §3.2.1). */
export const MCP_CELL_MAX = 2048;
/** `bridge.runQuery`'s rows, as JSON, are cut at this many bytes (plan §3.2.1). */
export const MCP_ROWS_MAX_BYTES = 1024 * 1024;
/** Lines `suite-mcp` sends: requests, at most 100 KiB of SQL each (plan §3.1.2). A longer one closes the socket. */
export const MCP_BRIDGE_CLIENT_LINE_MAX = 1024 * 1024;
/** Lines the core sends: replies and events, a finding's 1 MiB screenshot as base64 among them (plan §3.1.2). */
export const MCP_BRIDGE_SERVER_LINE_MAX = 2 * 1024 * 1024;
/** Calls one client may have in flight; the next is refused `busy` (plan §3.1.2). */
export const MCP_CALLS_PER_CLIENT_MAX = 4;
/** Calls in flight on one protected connection, across every client (plan §3.1.2, Q16). */
export const MCP_PROTECTED_CALLS_MAX = 2;

const count = z.number().int().nonnegative();
const name = z.string().min(1).max(256);
const connectionId = McpConnectionIdSchema;
const target = { connectionId, database: name.optional() };
const sql = z.string().min(1).max(MCP_SQL_MAX);
const instant = McpInstantSchema;
const projectRef = McpProjectRefSchema;
const tools = z.array(McpToolSchema).max(MCP_TOOLS.length);

/** A result cell as JSON: text cut at MCP_CELL_MAX characters; binary values travel as their size only. */
export const McpCellSchema = z.union([
  z.string().max(MCP_CELL_MAX),
  z.number(),
  z.boolean(),
  z.null(),
  z.strictObject({ binary: count }),
]);
export type McpCell = z.infer<typeof McpCellSchema>;

// Results are strict objects (review of #421): a field nobody allow-listed fails validation rather than reach an agent.

/** A connection an agent can see: no host, port, user or database URL. */
export const McpConnectionSchema = z.strictObject({
  id: connectionId,
  name: z.string(),
  engine: EngineIdSchema,
  environment: z.strictObject({
    tag: EnvironmentTagSchema,
    key: EnvironmentKeySchema.nullable(),
    name: z.string().nullable(),
  }),
  project: projectRef,
  writes: z.boolean(),
});
export type McpConnection = z.infer<typeof McpConnectionSchema>;

export const McpSchemasSchema = z.strictObject({
  databases: z.array(
    z.strictObject({
      name: z.string(),
      schemas: z.array(
        z.strictObject({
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
export const McpTableSchema = z.strictObject({
  database: z.string().nullable(),
  schema: z.string().nullable(),
  name: z.string(),
  comment: z.string().nullable(),
  columns: z.array(
    z.strictObject({
      name: z.string(),
      type: z.string(),
      nullable: z.boolean(),
      default: z.string().nullable(),
      comment: z.string().nullable(),
    }),
  ),
  primaryKey: columnsRef,
  indexes: z.array(z.strictObject({ name: z.string(), columns: columnsRef, unique: z.boolean() })),
  foreignKeys: z.array(
    z.strictObject({
      name: z.string().nullable(),
      columns: columnsRef,
      references: z.strictObject({ schema: z.string().nullable(), table: z.string(), columns: columnsRef }),
    }),
  ),
  referencedBy: z.array(
    z.strictObject({ schema: z.string().nullable(), table: z.string(), columns: columnsRef }),
  ),
  checks: z.array(z.strictObject({ name: z.string().nullable(), expression: z.string() })),
});
export type McpTable = z.infer<typeof McpTableSchema>;

/**
 * Rows as JSON, with what the caps cut: rows past the limit, bytes past MCP_ROWS_MAX_BYTES (the rows' JSON), and how
 * many cells were shortened.
 */
export const McpRowsSchema = z.strictObject({
  columns: z.array(z.strictObject({ name: z.string(), type: z.string().nullable() })),
  rows: z
    .array(z.array(McpCellSchema))
    .max(MCP_ROWS_MAX)
    .refine(
      (rows) => new TextEncoder().encode(JSON.stringify(rows)).length <= MCP_ROWS_MAX_BYTES,
      `At most ${MCP_ROWS_MAX_BYTES} bytes of JSON`,
    ),
  truncated: z.strictObject({ rows: z.boolean(), bytes: z.boolean(), cells: count }),
  ms: count,
});
export type McpRows = z.infer<typeof McpRowsSchema>;

/** Text an agent gets, at most MCP_TEXT_MAX characters (a finding's fields too, the review of #435). */
const text = z.string().max(MCP_TEXT_MAX);
const McpTextSchema = z.strictObject({ text, truncated: z.boolean() });

const pull = z.strictObject({ number: z.number().int().positive(), title: text });
export const McpFindingSummarySchema = z.strictObject({
  id: FindingIdSchema,
  title: text,
  pull,
  step: z.strictObject({ title: text }).nullable(),
  sha: text,
  url: text.nullable(),
  createdAt: instant,
  counts: z.strictObject({ requests: count, diffTables: count }),
  posted: z.boolean(),
});
export type McpFindingSummary = z.infer<typeof McpFindingSummarySchema>;

export const MCP_FINDING_PARTS = ['requests', 'diff', 'screenshot'] as const;

/** A finding with what `include` asked for; a part not asked for, or not there, is null. */
export const McpFindingSchema = z.strictObject({
  finding: McpFindingSummarySchema.omit({ counts: true, posted: true }).extend({ description: text }),
  requests: z.array(CapturedRequestSchema).max(MCP_FINDING_REQUESTS_MAX).nullable(),
  requestsOmitted: count,
  diff: RowsDiffSchema.nullable(),
  screenshot: z
    .strictObject({
      mime: z.enum(['image/png', 'image/jpeg']),
      base64: z.string().max(Math.ceil(MCP_SCREENSHOT_MAX_BYTES / 3) * 4),
    })
    .nullable(),
});
export type McpFinding = z.infer<typeof McpFindingSchema>;

/** A deploy as the local store keeps it: no Server path, no logs (plan §3.5.3). */
export const McpDeploySchema = z.strictObject(
  DeployRunSummarySchema.pick({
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
  }).shape,
);
export type McpDeploy = z.infer<typeof McpDeploySchema>;

// Server observability (2.68.0): the monitor's records as agents get them. Allow-listed fields of what the app shows,
// its text the stored, redacted text: no host, login, address, path, access or log source.

const watched = MonitoredServerSchema.shape;
/** A watched Server linked to the agent's Project, with that Project's environments on it. */
export const McpMonitorServerSchema = z.strictObject({
  serverId: watched.serverId,
  name: watched.name,
  environments: z.array(EnvironmentKeySchema).max(MONITOR_LINKS_MAX),
  state: watched.state,
  lastCheckedAt: watched.lastCheckedAt,
  lastError: watched.lastError,
  os: MonitorNameSchema.nullable(),
  kernel: watched.kernel,
  uptimeSeconds: watched.uptimeSeconds,
  latest: z.strictObject(watched.latest.shape),
  counts: z.strictObject(watched.counts.omit({ vulns: true }).shape),
});
export type McpMonitorServer = z.infer<typeof McpMonitorServerSchema>;

export const McpMonitorAlertSchema = z.strictObject(
  MonitorAlertSchema.pick({
    alertId: true,
    serverId: true,
    ruleId: true,
    subject: true,
    severity: true,
    state: true,
    title: true,
    body: true,
    openedAt: true,
    resolvedAt: true,
  }).shape,
);
export type McpMonitorAlert = z.infer<typeof McpMonitorAlertSchema>;

export const McpMonitorErrorGroupSchema = z.strictObject(
  MonitorErrorGroupSummarySchema.pick({
    groupId: true,
    serverId: true,
    kind: true,
    level: true,
    title: true,
    culprit: true,
    count: true,
    firstSeen: true,
    lastSeen: true,
    status: true,
    regressedAt: true,
  }).shape,
);
export type McpMonitorErrorGroup = z.infer<typeof McpMonitorErrorGroupSchema>;

/** A stored log line, with its source's kind in place of the source. */
export const McpMonitorLogEntrySchema = z.strictObject({
  ...MonitorLogEntrySchema.pick({
    at: true,
    approx: true,
    level: true,
    message: true,
    detail: true,
    groupId: true,
    release: true,
  }).shape,
  kind: MonitorLogKindSchema,
});
export type McpMonitorLogEntry = z.infer<typeof McpMonitorLogEntrySchema>;

const monitorCursor = z.string().min(1).max(512);

/**
 * Newest first. `truncated`: the page ended early so that it fits the bridge's line; `nextCursor` goes on from its
 * last line, so no line is skipped.
 */
export const McpMonitorLogPageSchema = z.strictObject({
  entries: z.array(McpMonitorLogEntrySchema).max(MCP_MONITOR_LOGS_MAX),
  nextCursor: monitorCursor.nullable(),
  truncated: z.boolean(),
});
export type McpMonitorLogPage = z.infer<typeof McpMonitorLogPageSchema>;

const pageLimit = (max: number) => z.number().int().min(1).max(max).optional();

/** Text an agent proposes for a connection: one line, at most `max` characters. */
const proposed = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((text) => !hasControl(text), 'No control characters');

export const MCP_BRIDGE_METHODS = {
  // Plan §3.1.2: each side proves it holds the token, and the token never crosses the socket. The client sends a nonce;
  // the server answers with its own and HMAC(token, "server" ‖ Nc ‖ Ns); the client checks it before sending anything
  // else, then proves itself with HMAC(token, "client" ‖ Nc ‖ Ns), its name and its folder.
  'bridge.hello': method(
    z.strictObject({ nonce: Base64Url32Schema }),
    z.strictObject({ nonce: Base64Url32Schema, proof: Base64Url32Schema }),
    '5.18',
  ),
  'bridge.prove': method(
    z.strictObject({
      proof: Base64Url32Schema,
      client: z.strictObject({ name: McpAgentNameSchema, version: z.string().max(64).nullable() }),
      root: LocalAbsolutePathSchema.max(4096).nullable(),
    }),
    z.strictObject({ project: projectRef, tools }),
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
    z.strictObject({ rowsAffected: count.nullable(), ms: count }),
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
      environmentKey: EnvironmentKeySchema.optional(),
      limit: z.number().int().min(1).max(MCP_DEPLOYS_MAX).optional(),
    }),
    z.array(McpDeploySchema).max(MCP_DEPLOYS_MAX),
    '5.18',
  ),
  // Server observability (2.68.0; WP 16.25): only while the setting `mcp.monitor` is on (`sourceOff` otherwise), and only
  // the watched Servers linked to the agent's Project; an agent in no Project has none. A Server it can't see, unknown
  // or not, is one NOT_FOUND. Each call reads what this computer stored and connects to no Server.
  'bridge.monitor.servers': method(
    NoParams,
    z.array(McpMonitorServerSchema).max(MCP_MONITOR_SERVERS_MAX),
    '16.25',
  ),
  // Newest first, across the Project's Servers without `serverId`.
  'bridge.monitor.alerts': method(
    z.strictObject({
      serverId: MonitorIdSchema.optional(),
      state: MonitorAlertStateSchema.optional(),
      limit: pageLimit(MCP_MONITOR_ALERTS_MAX),
    }),
    z.array(McpMonitorAlertSchema).max(MCP_MONITOR_ALERTS_MAX),
    '16.25',
  ),
  // By `sort` (lastSeen when none), across the Project's Servers without `serverId`.
  'bridge.monitor.errorGroups': method(
    z.strictObject({
      serverId: MonitorIdSchema.optional(),
      status: MonitorErrorStatusSchema.optional(),
      sort: z.enum(MONITOR_ERROR_SORTS).optional(),
      limit: pageLimit(MCP_MONITOR_ERROR_GROUPS_MAX),
    }),
    z.array(McpMonitorErrorGroupSchema).max(MCP_MONITOR_ERROR_GROUPS_MAX),
    '16.25',
  ),
  // One Server's lines, as monitor.logs.search finds them: `text` as quoted terms, never as query syntax.
  'bridge.monitor.logs': method(
    z.strictObject({
      serverId: MonitorIdSchema,
      text: MonitorLogFilterSchema.shape.text,
      minLevel: MonitorLogLevelSchema.optional(),
      from: instant.optional(),
      to: instant.optional(),
      groupId: MonitorIdSchema.optional(),
      cursor: monitorCursor.optional(),
      limit: pageLimit(MCP_MONITOR_LOGS_MAX),
    }),
    McpMonitorLogPageSchema,
    '16.25',
  ),
  // 2.84.0: a connection the agent proposes, from a URL, fields, or both (the fields win). The core checks the engine
  // against its drivers, parses the URL with that engine's own parser, and holds the proposal in memory, its password
  // with it, linked to the agent's own Project environment (the folder it proved). It saves and connects nothing: the
  // user reviews the filled form in {applet.database}. `tooManyProposals` past the caps.
  'bridge.proposeConnection': method(
    z
      .strictObject({
        url: proposed(CONNECTION_PROPOSAL_URL_MAX).optional(),
        // An engine id's shape; the core checks it is one of its drivers.
        engine: z
          .string()
          .regex(/^[a-z][a-z0-9-]{1,63}$/)
          .optional(),
        host: proposed(CONNECTION_PROPOSAL_TEXT_MAX).optional(),
        port: z.number().int().min(1).max(65535).optional(),
        database: proposed(CONNECTION_PROPOSAL_TEXT_MAX).optional(),
        username: proposed(CONNECTION_PROPOSAL_TEXT_MAX).optional(),
        password: proposed(CONNECTION_PROPOSAL_TEXT_MAX).optional(),
        name: proposed(CONNECTION_PROPOSAL_TEXT_MAX).optional(),
      })
      .refine(({ url, engine }) => url !== undefined || engine !== undefined, 'A URL, or an engine'),
    z.strictObject({ proposalId: ConnectionProposalIdSchema }),
    '5.18',
  ),
} as const;

/**
 * The tools available now changed (access, sources or the Project's links): `suite-mcp` tells its client. Sent to each
 * proven client on its own, since each sees its own Project's tools (review of #421).
 */
export const MCP_BRIDGE_EVENTS = {
  'bridge.changed': event(z.strictObject({ tools }), 'origin'),
} as const;

export type McpBridgeMethodName = keyof typeof MCP_BRIDGE_METHODS;
export type McpBridgeMethods = {
  [M in McpBridgeMethodName]: {
    params: ParamsOf<typeof MCP_BRIDGE_METHODS, M>;
    result: ResultOf<typeof MCP_BRIDGE_METHODS, M>;
  };
};

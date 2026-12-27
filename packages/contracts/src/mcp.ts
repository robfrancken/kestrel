import { z } from 'zod';

import { event, method, NoParams, VoidResult } from './catalog';
import { SuiteErrorCodeSchema } from './errors';

// WP 5.18 (2.39.0, 02 §5.ap; plan `.superpowers/plans/2026-10-28-wp-5.18-mcp-server.md` §5.1): the suite MCP server as
// the app's windows see it. The bridge, its on/off switch and each connection's access are held by the core, never in
// settings or on a connection, so no import, duplicate, URL or sync can turn them on. The bridge's own catalog, which
// no window can call, is in mcp-bridge.ts.

export const MCP_CLIENTS = ['claudeCode', 'cursor', 'generic'] as const;
export type McpClient = (typeof MCP_CLIENTS)[number];

/** What an agent may read besides opted-in connections, each off until the user turns it on (plan §3.5). */
export const MCP_SOURCES = ['findings', 'requests', 'deploys'] as const;
export type McpSource = (typeof MCP_SOURCES)[number];

/** Every tool `suite-mcp` can list. None sends data anywhere or runs code (plan §3.4.2). */
export const MCP_TOOLS = [
  'list_connections',
  'list_schemas',
  'describe_table',
  'run_query',
  'explain_query',
  'run_write',
  'list_findings',
  'get_finding',
  'list_requests',
  'get_request',
  'list_deploys',
  // Server observability (2.68.0): the monitor's records, read-only, while the setting `mcp.monitor` is on.
  'monitor_list_servers',
  'monitor_list_alerts',
  'monitor_list_error_groups',
  'monitor_search_logs',
  // 2.84.0: a connection the agent proposes. It is held in memory, and nothing is saved until the user reviews the
  // filled form and presses Save.
  'propose_connection',
] as const;
export type McpTool = (typeof MCP_TOOLS)[number];

/**
 * `data.reason` of a bridge refusal (INVALID_INPUT or READ_ONLY_VIOLATION). `notVisible` is the same for an unknown
 * id, one not opted in, one out of the agent's Project and one that needs confirming again, so it never says which.
 */
export const MCP_REASONS = [
  'oneStatement',
  'readsOnly',
  'kindNotAllowed',
  'functionNotAllowed',
  'writesOff',
  'protectedEnvironment',
  'needsConfirmation',
  'needsPrompt',
  'notVisible',
  'sourceOff',
  'preConnectCommand',
  'readOnlyUnavailable',
  'busy',
  'nameMismatch',
  // #448 (2.42.0): the write changed more than `mcp.writeRowsMax` rows, so it was rolled back.
  'tooManyRows',
  // 2.84.0: the agent already has CONNECTION_PROPOSALS_PER_CLIENT_MAX proposals waiting, or every agent together has
  // CONNECTION_PROPOSALS_MAX.
  'tooManyProposals',
] as const;
export type McpReason = (typeof MCP_REASONS)[number];

export const MCP_CLIENTS_MAX = 8;
/** The launcher's environment variables: `ELECTRON_RUN_AS_NODE` and a few an install needs. */
export const MCP_LAUNCHER_ENV_MAX = 8;
export const MCP_AGENT_NAME_MAX = 64;
export const MCP_ACTIVITY_MAX = 500;

export const McpClientSchema = z.enum(MCP_CLIENTS);
export const McpSourceSchema = z.enum(MCP_SOURCES);
export const McpToolSchema = z.enum(MCP_TOOLS);
export const McpReasonSchema = z.enum(MCP_REASONS);

/** The shapes mcp.ts and mcp-bridge.ts share: one copy each (review of #421). */
export const McpInstantSchema = z.iso.datetime({ offset: true });
export const McpConnectionIdSchema = z.string().min(1).max(256);
/** The agent's Project, from its folder (plan §3.1.5); null when the folder is in none. */
export const McpProjectRefSchema = z.strictObject({ id: z.string(), name: z.string() }).nullable();
/** An agent's name as its client gave it: a label, never an identity. */
export const McpAgentNameSchema = z.string().min(1).max(MCP_AGENT_NAME_MAX);
const instant = McpInstantSchema;
const connectionId = McpConnectionIdSchema;
const projectRef = McpProjectRefSchema;

const writesNeedRead = (access: { read: boolean; writes: boolean }): boolean => access.read || !access.writes;

/**
 * One connection's access. `needsConfirm`: read is on, the connection has since become protected, and the user hasn't
 * confirmed it again, so the bridge treats it as not visible (plan §3.1.4).
 */
export const McpAccessSchema = z
  .object({
    connectionId,
    read: z.boolean(),
    writes: z.boolean(),
    needsConfirm: z.boolean(),
    updatedAt: instant,
  })
  .refine(writesNeedRead, 'Writes need read');
export type McpAccess = z.infer<typeof McpAccessSchema>;

export const McpClientInfoSchema = z.object({
  name: McpAgentNameSchema,
  version: z.string().max(64).nullable(),
  project: projectRef,
  connectedAt: instant,
});
export type McpClientInfo = z.infer<typeof McpClientInfoSchema>;

/** How a client starts `suite-mcp` on this computer (plan §3.6); `temporary` when the app runs from a disk image. */
export const McpLauncherSchema = z.object({
  command: z.string().min(1).max(4096),
  args: z.array(z.string().max(4096)).max(16),
  env: z
    .record(z.string().max(64), z.string().max(4096))
    .refine(
      (env) => Object.keys(env).length <= MCP_LAUNCHER_ENV_MAX,
      `At most ${MCP_LAUNCHER_ENV_MAX} variables`,
    ),
  temporary: z.boolean(),
});
export type McpLauncher = z.infer<typeof McpLauncherSchema>;

export const McpStatusSchema = z.object({
  enabled: z.boolean(),
  listening: z.boolean(),
  clients: z.array(McpClientInfoSchema).max(MCP_CLIENTS_MAX),
  sources: z.object({ findings: z.boolean(), requests: z.boolean(), deploys: z.boolean() }),
  launcher: McpLauncherSchema.nullable(),
});
export type McpStatus = z.infer<typeof McpStatusSchema>;

/** A setup snippet for this computer: a command to paste in a terminal, or JSON for the client's config file. */
export const McpSnippetSchema = z.object({
  client: McpClientSchema,
  kind: z.enum(['command', 'json']),
  text: z.string().max(16 * 1024),
  file: z.string().max(4096).nullable(),
});
export type McpSnippet = z.infer<typeof McpSnippetSchema>;

/** One bridge call, kept in memory (plan §3.9). `target` is a name or an id, never SQL or data. */
export const McpActivitySchema = z.strictObject({
  id: z.string().min(1).max(64),
  at: instant,
  agent: McpAgentNameSchema,
  projectId: z.string().nullable(),
  tool: McpToolSchema,
  target: z.string().max(256).nullable(),
  status: z.enum(['ok', 'refused', 'error']),
  reason: z.union([McpReasonSchema, SuiteErrorCodeSchema]).nullable(),
  ms: z.number().int().nonnegative(),
});
export type McpActivity = z.infer<typeof McpActivitySchema>;

export const MCP_METHODS = {
  'mcp.status': method(NoParams, McpStatusSchema, '5.18'),
  // On starts the bridge (a local socket or pipe and its token file); off removes both and disconnects every client.
  'mcp.setEnabled': method(z.strictObject({ enabled: z.boolean() }), McpStatusSchema, '5.18'),
  'mcp.access.list': method(NoParams, z.array(McpAccessSchema), '5.18'),
  // INVALID_INPUT `protectedEnvironment` for writes on a protected connection, and `nameMismatch` when read on one
  // isn't confirmed with the connection's name (the typed rung, enforced in the core).
  'mcp.access.set': method(
    z
      .strictObject({
        connectionId,
        read: z.boolean(),
        writes: z.boolean(),
        confirmName: z.string().max(256).optional(),
      })
      .refine(writesNeedRead, 'Writes need read'),
    McpAccessSchema,
    '5.18',
  ),
  'mcp.sources.set': method(
    z.strictObject({ source: McpSourceSchema, enabled: z.boolean() }),
    McpStatusSchema,
    '5.18',
  ),
  // A new token; every connected client is disconnected and reconnects with it.
  'mcp.rotateToken': method(NoParams, VoidResult, '5.18'),
  // This computer's snippets; empty when there is no launcher.
  'mcp.snippets': method(NoParams, z.array(McpSnippetSchema).max(8), '5.18'),
  'mcp.activity.list': method(
    z.strictObject({ limit: z.number().int().min(1).max(MCP_ACTIVITY_MAX).optional() }),
    z.array(McpActivitySchema).max(MCP_ACTIVITY_MAX),
    '5.18',
  ),
} as const;

export const MCP_EVENTS = {
  'mcp.changed': event(McpStatusSchema, 'broadcast'),
  'mcp.activity': event(McpActivitySchema, 'broadcast'),
} as const;

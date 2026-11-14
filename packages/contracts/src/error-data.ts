import { z } from 'zod';

import { PACKAGE_MANAGERS } from './applets/sites/sites';
import { CLOUD_TOOLS } from './cloud';

// Error details the renderer can name (2.49.0, 02 §5.az). Every field is optional: a raiser that doesn't know one
// leaves it out, and a reader falls back to the code's generic wording. None ever holds a secret: a tool is one of
// the ids below, never a path or a command line, and a host is a bare name or address, never a URL or a user.

/** The database client tools import and export run (spec 02 §5.19), by the name they are found under. */
export const TRANSFER_TOOLS = [
  'pg_dump',
  'pg_restore',
  'psql',
  'mysqldump',
  'mysql',
  'mariadb-dump',
  'mariadb',
] as const;
export type TransferTool = (typeof TRANSFER_TOOLS)[number];

/**
 * The programs the core looks for and names in TOOL_NOT_FOUND's `data.tool`. A program the user chose (an editor
 * command, a pre-connect command, a site's own script) has no id, so its error names none.
 */
export const TOOL_IDS = [
  'git',
  'node',
  'php',
  ...PACKAGE_MANAGERS,
  ...TRANSFER_TOOLS,
  ...CLOUD_TOOLS,
] as const;
export type ToolId = (typeof TOOL_IDS)[number];

/** `data` of TOOL_NOT_FOUND, beside the raiser's own fields (`phase`, `reason`). */
export interface ToolNotFoundData {
  tool?: ToolId;
}

/** `data` of CONNECTION_REFUSED, CONNECTION_TIMEOUT and SSH_CONNECT_FAILED: where the connection was going. */
export interface ConnectionErrorData {
  host?: string; // as configured: through a tunnel, the server's host, not the tunnel's local end
  port?: number;
}

/** A host name or address as written, without a scheme, a path, a query or a user (`user@host`). */
export const ERROR_HOST_PATTERN = /^[^\s/\\@?#%]{1,253}$/;

export const ToolIdSchema = z.enum(TOOL_IDS);
export const ToolNotFoundDataSchema = z.object({ tool: ToolIdSchema.optional() });
export const ConnectionErrorDataSchema = z.object({
  host: z.string().regex(ERROR_HOST_PATTERN).optional(),
  port: z.number().int().min(1).max(65_535).optional(),
});

const TOOLS: ReadonlySet<string> = new Set(TOOL_IDS);

/** `data.tool` for a TOOL_NOT_FOUND about `name`: its id when it is one, else nothing. */
export function toolData(name: string): ToolNotFoundData {
  return TOOLS.has(name) ? { tool: name as ToolId } : {};
}

/** `data.host` and `data.port` for a connection error: each only when it is valid, so no URL or user reaches it. */
export function endpointData(
  host: string | null | undefined,
  port: number | null | undefined,
): ConnectionErrorData {
  const valid = ConnectionErrorDataSchema.shape;
  const data: ConnectionErrorData = {};
  if (typeof host === 'string' && valid.host.safeParse(host).success) data.host = host;
  if (typeof port === 'number' && valid.port.safeParse(port).success) data.port = port;
  return data;
}

import { z } from 'zod';

import { McpAgentNameSchema } from './mcp';
import { SafetyOriginSchema, type SafetyOrigin } from './safety';

// Spec 02 §2.13: the in-app console log (SQL-12). Records SQL text, never parameter values from secrets.

export interface ConsoleEntry {
  id: string;
  connectionId: string;
  sessionKey: string;
  origin: SafetyOrigin;
  sql: string;
  startedAt: string;
  durationMs: number;
  status: 'ok' | 'error' | 'cancelled';
  rowCount: number | null;
  rowsAffected: number | null;
  error: string | null;
  /** WP 5.18: the MCP client's name, for origin `mcp`; a label the client chose, shown only as text. */
  agent?: string | null;
}

export const ConsoleEntrySchema = z.object({
  id: z.string(),
  connectionId: z.string(),
  sessionKey: z.string(),
  origin: SafetyOriginSchema,
  sql: z.string(),
  startedAt: z.string(),
  durationMs: z.number(),
  status: z.enum(['ok', 'error', 'cancelled']),
  rowCount: z.number().nullable(),
  rowsAffected: z.number().nullable(),
  error: z.string().nullable(),
  agent: McpAgentNameSchema.nullable().optional(),
});

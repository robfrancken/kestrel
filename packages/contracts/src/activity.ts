import { z } from 'zod';

import { boundedList } from './bounded';
import { ObjectRefSchema, type ObjectRef } from './objects';
import { utf8Text } from './text';

// WP 4.1 for WP 5.10 (server activity): sessions, locks, server status and variables.
//
// A kill is SQL like any other: the driver builds it (`Dialect.kill`), and the core gates that exact statement under
// the `admin` safety origin, then runs it on a short-lived extra session. Its ConfirmationRequired names the target
// session (`process`). A kill the user lacks the privilege for rejects with QUERY_ERROR and
// `data: { reason: 'missingPrivilege', privilege }`, the privilege as the engine names it (`pg_signal_backend`,
// `CONNECTION_ADMIN`, …). The core hands Dialect.kill the target's backend start as it listed it, so an engine that
// can (Postgres) ends only the session that still started then, never another that took its id (review of #198).

export const PROCESS_ID_MAX_LENGTH = 64;
/** A session's query text, in UTF-8; longer text is cut and marked `queryTruncated`. */
export const PROCESS_QUERY_MAX_BYTES = 16 * 1024;
/** The query text a kill's confirmation shows. */
export const KILL_QUERY_PREVIEW_MAX = 500;
export const PROCESSES_MAX = 5000;
export const LOCKS_MAX = 10_000;
export const SERVER_VARIABLES_MAX = 5000;
/** The longest privilege name ServerStatus.limitedBy carries: a name, never a message (review of #198). */
export const LIMITED_BY_MAX_LENGTH = 64;

export type KillMode = 'query' | 'connection';

export interface ServerProcess {
  id: string; // the engine's backend id: a Postgres pid, a MySQL thread id
  user: string | null;
  database: string | null;
  clientAddress: string | null;
  applicationName: string | null;
  state: 'active' | 'idle' | 'idleInTransaction' | 'waiting' | 'other';
  query: string | null; // at most PROCESS_QUERY_MAX_BYTES
  queryTruncated: boolean;
  backendStartedAt: string | null; // ISO 8601
  queryStartedAt: string | null;
  durationMs: number | null;
  wait: string | null; // what it waits on, in the engine's words
  blockedBy: string[]; // process ids
  background: boolean; // a server worker, not a client session
  own: boolean; // one of this connection's own sessions
}

export interface ServerLock {
  processId: string;
  lockType: string;
  mode: string;
  granted: boolean;
  relation: ObjectRef | null;
}

export interface ServerStatus {
  version: string;
  uptimeSeconds: number | null;
  connections: { current: number; max: number | null };
  replica: { role: 'primary' | 'replica'; lagSeconds: number | null } | null;
  ssl: boolean | null;
  features: string[]; // engine features worth showing: 'pg_stat_statements', 'performance_schema', …
  // WP 5.10 (K1): the privilege the account lacks to see every session in full, as the engine names it
  // ('pg_read_all_stats', 'PROCESS'); null or absent when it sees them all.
  limitedBy?: string | null;
}

export interface ServerVariable {
  name: string;
  value: string;
  source: string | null; // where the value comes from: 'default', 'configuration file', 'session', …
  pendingRestart: boolean | null;
  description: string | null;
}

/** The session a kill's ConfirmationRequired names, so the user sees whose work ends, not only a pid. */
export interface KillTarget {
  id: string;
  user: string | null;
  database: string | null;
  query: string | null; // at most KILL_QUERY_PREVIEW_MAX characters
  queryTruncated: boolean;
}

const id = z.string().min(1).max(PROCESS_ID_MAX_LENGTH);

export const ProcessIdSchema = id;
export const KillModeSchema = z.enum(['query', 'connection']);

export const ServerProcessSchema = z.object({
  id,
  user: z.string().nullable(),
  database: z.string().nullable(),
  clientAddress: z.string().nullable(),
  applicationName: z.string().nullable(),
  state: z.enum(['active', 'idle', 'idleInTransaction', 'waiting', 'other']),
  query: utf8Text(PROCESS_QUERY_MAX_BYTES, 'A query').nullable(),
  queryTruncated: z.boolean(),
  backendStartedAt: z.string().nullable(),
  queryStartedAt: z.string().nullable(),
  durationMs: z.number().nonnegative().nullable(),
  wait: z.string().nullable(),
  blockedBy: z.array(id),
  background: z.boolean(),
  own: z.boolean(),
});

export const ServerLockSchema = z.object({
  processId: id,
  lockType: z.string(),
  mode: z.string(),
  granted: z.boolean(),
  relation: ObjectRefSchema.nullable(),
});

export const ServerStatusSchema = z.object({
  version: z.string(),
  uptimeSeconds: z.number().nonnegative().nullable(),
  connections: z.object({
    current: z.number().int().nonnegative(),
    max: z.number().int().nonnegative().nullable(),
  }),
  replica: z
    .object({ role: z.enum(['primary', 'replica']), lagSeconds: z.number().nonnegative().nullable() })
    .nullable(),
  ssl: z.boolean().nullable(),
  features: z.array(z.string()),
  limitedBy: z.string().max(LIMITED_BY_MAX_LENGTH).nullable().optional(),
});

export const ServerVariableSchema = z.object({
  name: z.string(),
  value: z.string(),
  source: z.string().nullable(),
  pendingRestart: z.boolean().nullable(),
  description: z.string().nullable(),
});

export const KillTargetSchema = z.object({
  id,
  user: z.string().nullable(),
  database: z.string().nullable(),
  query: z.string().max(KILL_QUERY_PREVIEW_MAX).nullable(),
  queryTruncated: z.boolean(),
});

export const ServerProcessListSchema = boundedList(ServerProcessSchema, PROCESSES_MAX);
export const ServerLockListSchema = boundedList(ServerLockSchema, LOCKS_MAX);

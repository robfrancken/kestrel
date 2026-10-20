import { z } from 'zod';

import { ObjectRefSchema, type ObjectRef } from './objects';

// WP 4.1 for WP 5.10 (server activity): sessions, locks, server status and variables. Killing runs under the `admin`
// safety origin. A kill the user lacks the privilege for rejects with QUERY_ERROR and `data: { missingPrivilege }`, the
// privilege the engine names (`pg_signal_backend`, `CONNECTION_ADMIN`, …).

export const PROCESS_ID_MAX_LENGTH = 64;

export type KillMode = 'query' | 'connection';

export interface ServerProcess {
  id: string; // the engine's backend id: a Postgres pid, a MySQL thread id
  user: string | null;
  database: string | null;
  clientAddress: string | null;
  applicationName: string | null;
  state: 'active' | 'idle' | 'idleInTransaction' | 'waiting' | 'other';
  query: string | null;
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
}

export interface ServerVariable {
  name: string;
  value: string;
  source: string | null; // where the value comes from: 'default', 'configuration file', 'session', …
  pendingRestart: boolean | null;
  description: string | null;
}

export const ProcessIdSchema = z.string().min(1).max(PROCESS_ID_MAX_LENGTH);
export const KillModeSchema = z.enum(['query', 'connection']);

export const ServerProcessSchema = z.object({
  id: z.string(),
  user: z.string().nullable(),
  database: z.string().nullable(),
  clientAddress: z.string().nullable(),
  applicationName: z.string().nullable(),
  state: z.enum(['active', 'idle', 'idleInTransaction', 'waiting', 'other']),
  query: z.string().nullable(),
  backendStartedAt: z.string().nullable(),
  queryStartedAt: z.string().nullable(),
  durationMs: z.number().nonnegative().nullable(),
  wait: z.string().nullable(),
  blockedBy: z.array(z.string()),
  background: z.boolean(),
  own: z.boolean(),
});

export const ServerLockSchema = z.object({
  processId: z.string(),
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
});

export const ServerVariableSchema = z.object({
  name: z.string(),
  value: z.string(),
  source: z.string().nullable(),
  pendingRestart: z.boolean().nullable(),
  description: z.string().nullable(),
});

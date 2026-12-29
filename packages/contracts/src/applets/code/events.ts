import { z } from 'zod';

import { event } from '#contracts/catalog';
import {
  QueryBindingSchema,
  QueryFactsSchema,
  type QueryBinding,
  type QueryFacts,
} from '#contracts/query-facts';
import { CodeTraceFrameSchema, CodeValueNodeSchema, type CodeTraceFrame, type CodeValueNode } from './values';

// Run-code design §3.3–§3.4 and §5: what a run streams to the window that started it, one event per framed line.
// Query-lens design §7 adds the lens's query facts, the writes summary and the statuses of the safety levels. The
// capture and snapshot design §16.1 (2.34.0) moves the query facts to query-facts.ts, which capture shares.

export const CODE_STATUS_CODES = [
  // Pre-run and boot failures: the run finishes 'failed' (§3.3).
  'phpNotFound',
  'phpTooOld',
  'vendorMissing',
  'dockerNotRunning',
  'serviceNotRunning',
  'sshFailed',
  'bootFailed',
  // Beyond spec §3.3: no Server linked, several linked, an invalid code section, the reserved 'sites' target.
  'targetInvalid',
  // 2.77.0: the PHP is Lerd's wrapper (code.runtimes), and its container can't reach the run's folder; detail: the
  // folder.
  'folderUnreachable',
  // Information.
  'started', // detail: PHP_VERSION (fills code.run.finished's php for every target)
  'rolledBack', // the rollback toggle's outcome …
  'rollbackUnavailable', // … or plain PHP, which has nothing to roll back
  'truncated', // detail: 'output' | 'queries': a per-run cap was hit
  'complete', // the loader's shutdown handler ran: the run ended normally (also after dd() or exit)
  // Query-lens design §5.1–§5.5: the safety levels.
  'readOnlyBlocked', // detail: the connection that refused a write; sent just before the exception
  'readOnlyUnavailable', // Read-only needs the app's database layer: plain PHP fails closed
  'statementBlocked', // detail: the refused statement's leading keywords ('COMMIT', 'CREATE TABLE')
  'protectionLost', // detail: the connection whose transaction ended under the run
  'applied', // detail: the committed connections, comma-separated
  'applyMismatch', // no detail: both summaries are the writes events of the Apply and its dry run
  'applyFailed', // detail: the connections that committed before a commit failed, comma-separated
] as const;

export type CodeStatusCode = (typeof CODE_STATUS_CODES)[number];

/** The status codes that end a run with outcome 'failed'. */
export const CODE_FAILURE_STATUSES: ReadonlySet<CodeStatusCode> = new Set<CodeStatusCode>([
  'phpNotFound',
  'phpTooOld',
  'vendorMissing',
  'dockerNotRunning',
  'serviceNotRunning',
  'sshFailed',
  'bootFailed',
  'targetInvalid',
  'folderUnreachable',
  'readOnlyUnavailable',
  'applyMismatch',
  'applyFailed',
]);

export const CODE_WRITE_OPERATIONS = ['insert', 'update', 'delete', 'truncate', 'ddl', 'other'] as const;

/** One line of the writes summary (§5.4): every statement of a run, per connection, operation and table. */
export interface CodeWrite {
  connection: string; // Laravel's connection name
  operation: (typeof CODE_WRITE_OPERATIONS)[number];
  table: string | null; // quotes removed, schema kept
  statements: number; // at least 1
  rows: number | null; // null when not counted
}

export type CodeBinding = QueryBinding;

// beyond spec §7: amendment 5 adds hand-off #2, which opens this statement at its error.
/** The statement a QueryException reports (hand-off #2). */
export interface CodeFailedQuery {
  sql: string;
  bindings: CodeBinding[];
  connection: string;
  driver?: string;
  database?: string | null;
  altered?: boolean;
}

/** Query-lens design §3.2: the facts past `connection` are optional, so run-code loaders and the mock stay valid. */
export interface CodeQueryEvent extends QueryFacts {
  type: 'query';
  scratchpadLine?: number | null;
}

export type CodeRunEvent =
  | { type: 'output'; stream: 'stdout' | 'stderr'; text: string }
  | { type: 'dump'; node: CodeValueNode }
  | CodeQueryEvent
  | { type: 'result'; node: CodeValueNode }
  | {
      type: 'exception';
      class: string;
      message: string;
      code: string;
      file: string | null;
      line: number | null;
      trace: CodeTraceFrame[];
      previous: Array<{ class: string; message: string; file: string | null; line: number | null }>;
      query?: CodeFailedQuery; // beyond spec §7: the failing statement of a QueryException (hand-off #2)
    }
  | { type: 'writes'; items: CodeWrite[] } // once per Dry run, Apply and Write run, before rolledBack or complete
  | { type: 'status'; code: CodeStatusCode; detail?: string };

export type CodeRunOutcome = 'ok' | 'exception' | 'failed' | 'cancelled' | 'timeout';

export const CodeStatusCodeSchema = z.enum(CODE_STATUS_CODES);

export const CodeRunOutcomeSchema = z.enum(['ok', 'exception', 'failed', 'cancelled', 'timeout']);

const fileLine = { file: z.string().nullable(), line: z.number().int().nullable() };
const lineNumber = z.number().int().min(1);
const rowCount = z.number().int().nonnegative();

export const CodeBindingSchema = QueryBindingSchema;

export const CodeWriteSchema = z.object({
  connection: z.string(),
  operation: z.enum(CODE_WRITE_OPERATIONS),
  table: z.string().nullable(),
  statements: z.number().int().min(1),
  rows: rowCount.nullable(),
});

export const CodeFailedQuerySchema = QueryFactsSchema.pick({
  sql: true,
  bindings: true,
  connection: true,
  driver: true,
  database: true,
  altered: true,
});

export const CodeRunEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('output'), stream: z.enum(['stdout', 'stderr']), text: z.string() }),
  z.object({ type: z.literal('dump'), node: CodeValueNodeSchema }),
  QueryFactsSchema.extend({ type: z.literal('query'), scratchpadLine: lineNumber.nullable().optional() }),
  z.object({ type: z.literal('result'), node: CodeValueNodeSchema }),
  z.object({
    type: z.literal('exception'),
    class: z.string(),
    message: z.string(),
    code: z.string(),
    ...fileLine,
    trace: z.array(CodeTraceFrameSchema),
    previous: z.array(z.object({ class: z.string(), message: z.string(), ...fileLine })),
    query: CodeFailedQuerySchema.optional(),
  }),
  z.object({ type: z.literal('writes'), items: z.array(CodeWriteSchema) }),
  z.object({ type: z.literal('status'), code: CodeStatusCodeSchema, detail: z.string().optional() }),
]);

export const CODE_EVENTS = {
  'code.run.event': event(z.object({ runId: z.string(), event: CodeRunEventSchema }), 'origin'),
  'code.run.finished': event(
    z.object({
      runId: z.string(),
      durationMs: z.number().nonnegative(),
      php: z.object({ version: z.string() }).nullable(),
      outcome: CodeRunOutcomeSchema,
      // 2.83.0 (hunt 7, call 3): the PHP process's exit status when it ended on its own, such as 3 after `exit(3);`;
      // null when it was stopped or the target can't tell. A core before 2.83.0 leaves it out.
      exitCode: z.number().int().nullable().optional(),
    }),
    'origin',
  ),
} as const;

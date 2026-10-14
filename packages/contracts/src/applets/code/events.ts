import { z } from 'zod';

import { event } from '#contracts/catalog';
import { CodeTraceFrameSchema, CodeValueNodeSchema, type CodeTraceFrame, type CodeValueNode } from './values';

// Run-code design §3.3–§3.4 and §5: what a run streams to the window that started it, one event per framed line.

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
  // Information.
  'started', // detail: PHP_VERSION (fills code.run.finished's php for every target)
  'rolledBack', // the rollback toggle's outcome …
  'rollbackUnavailable', // … or plain PHP, which has nothing to roll back
  'truncated', // detail: 'output' | 'queries': a per-run cap was hit
  'complete', // the loader's shutdown handler ran: the run ended normally (also after dd() or exit)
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
]);

export type CodeRunEvent =
  | { type: 'output'; stream: 'stdout' | 'stderr'; text: string }
  | { type: 'dump'; node: CodeValueNode }
  | {
      type: 'query';
      sql: string;
      bindings: Array<string | number | boolean | null>;
      timeMs: number;
      connection: string;
    }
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
    }
  | { type: 'status'; code: CodeStatusCode; detail?: string };

export type CodeRunOutcome = 'ok' | 'exception' | 'failed' | 'cancelled' | 'timeout';

export const CodeStatusCodeSchema = z.enum(CODE_STATUS_CODES);

export const CodeRunOutcomeSchema = z.enum(['ok', 'exception', 'failed', 'cancelled', 'timeout']);

const fileLine = { file: z.string().nullable(), line: z.number().int().nullable() };

export const CodeRunEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('output'), stream: z.enum(['stdout', 'stderr']), text: z.string() }),
  z.object({ type: z.literal('dump'), node: CodeValueNodeSchema }),
  z.object({
    type: z.literal('query'),
    sql: z.string(),
    bindings: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
    timeMs: z.number().nonnegative(),
    connection: z.string(),
  }),
  z.object({ type: z.literal('result'), node: CodeValueNodeSchema }),
  z.object({
    type: z.literal('exception'),
    class: z.string(),
    message: z.string(),
    code: z.string(),
    ...fileLine,
    trace: z.array(CodeTraceFrameSchema),
    previous: z.array(z.object({ class: z.string(), message: z.string(), ...fileLine })),
  }),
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
    }),
    'origin',
  ),
} as const;

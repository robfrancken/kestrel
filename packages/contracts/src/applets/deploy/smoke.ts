import { z } from 'zod';

import { EnvironmentKeySchema } from '#contracts/projects';
import { DeployIdSchema, DeployRecordIdSchema } from './runs';
import { SMOKE_CHECKS_MAX, SmokeCheckIdSchema, SmokeCheckNameSchema } from './smoke-checks';

// Deploy Phase 4 plan §3.1 (2.36.0; DEPLOY-38, workflow 10): smoke checks after a deploy. The recipe lists them, and
// they join its approval: main's "Run a program?" box shows each one verbatim, and nothing runs unapproved. A `code`
// check runs at `code`'s readOnly level on the environment's Server; a `sql` check reads through the database
// connection linked to the Project environment, read-only and under the safety gate. A failed check offers a
// rollback; it never rolls back by itself.
//
// Approval of the plan, PR 2: a SQL check's result keeps no row value. It holds a count, a number or a boolean, and
// whether the expectation matched; a text scalar is shown only when it matched (so it is the user's own expected
// text) and is never stored. An error keeps its code only, since a driver's message can quote a row's value.

/** The runs kept per environment (Q4). */
export const SMOKE_RUNS_KEPT = 10;
export const SMOKE_PREVIEW_MAX_LENGTH = 500;
export const SMOKE_ERROR_CODE_MAX_LENGTH = 32;

export const SMOKE_RUN_STATES = ['running', 'passed', 'failed', 'error'] as const;
export type SmokeRunState = (typeof SMOKE_RUN_STATES)[number];

export const SMOKE_CHECK_STATUSES = ['passed', 'failed', 'error', 'skipped'] as const;
export type SmokeCheckStatus = (typeof SMOKE_CHECK_STATUSES)[number];

/**
 * Why a check errored or was skipped: no linked connection, a connection that failed, a statement the gate refused as
 * a write, `code` not here or unable to enforce read-only (plain PHP), its 30 s, or the run's 3 minutes.
 */
export const SMOKE_CHECK_REASONS = [
  'notLinked',
  'connectionFailed',
  'refusedWrite',
  'codeUnavailable',
  'readOnlyUnavailable',
  'timeout',
  'outOfTime',
  'failed',
] as const;
export type SmokeCheckReason = (typeof SMOKE_CHECK_REASONS)[number];

/** `user`: Run on the smoke view; `afterDeploy`: the environment's `smokeAfterDeploy`. */
export const SMOKE_TRIGGERS = ['user', 'afterDeploy'] as const;
export type SmokeTrigger = (typeof SMOKE_TRIGGERS)[number];

interface SmokeCheckResultBase {
  id: string;
  name: string;
  status: SmokeCheckStatus;
  ms: number | null;
  reason: SmokeCheckReason | null;
}

export interface SmokeSqlCheckResult extends SmokeCheckResultBase {
  kind: 'sql';
  rows: number | null; // how many rows came back, at most the 100 read
  value: number | boolean | null; // the first cell when it is a number or a boolean; never text
  matched: boolean | null;
  errorCode: string | null; // SQLSTATE or the driver's code
}

export interface SmokeCodeCheckResult extends SmokeCheckResultBase {
  kind: 'code';
  preview: string | null; // the returned value, redacted
  message: string | null; // the exception's message, redacted
}

export type SmokeCheckResult = SmokeSqlCheckResult | SmokeCodeCheckResult;

export interface SmokeRunSummary {
  smokeRunId: string;
  deployId: string;
  projectId: string;
  environmentKey: string;
  trigger: SmokeTrigger;
  state: SmokeRunState;
  startedAt: string;
  finishedAt: string | null;
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
}

export interface SmokeRun extends SmokeRunSummary {
  checks: SmokeCheckResult[];
}

/** `data` of a `smoke` timeline entry: ids and counts, never a check's text or result. */
export interface SmokeTimelineData {
  smokeRunId: string;
  deployId: string;
  trigger: SmokeTrigger;
  outcome: Exclude<SmokeRunState, 'running'>;
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
  failedIds: string[];
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

const count = z.number().int().nonnegative();
const iso = z.string();

export const SmokeRunStateSchema = z.enum(SMOKE_RUN_STATES);
export const SmokeCheckStatusSchema = z.enum(SMOKE_CHECK_STATUSES);
export const SmokeCheckReasonSchema = z.enum(SMOKE_CHECK_REASONS);
export const SmokeTriggerSchema = z.enum(SMOKE_TRIGGERS);

const resultBase = {
  id: SmokeCheckIdSchema,
  name: SmokeCheckNameSchema,
  status: SmokeCheckStatusSchema,
  ms: count.nullable(),
  reason: SmokeCheckReasonSchema.nullable(),
};
const short = z.string().max(SMOKE_PREVIEW_MAX_LENGTH);

export const SmokeCheckResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...resultBase,
    kind: z.literal('sql'),
    rows: count.nullable(),
    value: z.union([z.number(), z.boolean()]).nullable(),
    matched: z.boolean().nullable(),
    errorCode: z
      .string()
      .regex(/^[A-Za-z0-9_.-]+$/)
      .max(SMOKE_ERROR_CODE_MAX_LENGTH)
      .nullable(),
  }),
  z.strictObject({
    ...resultBase,
    kind: z.literal('code'),
    preview: short.nullable(),
    message: short.nullable(),
  }),
]);

export const SmokeRunIdSchema = DeployRecordIdSchema;

export const SmokeRunSummarySchema = z.object({
  smokeRunId: SmokeRunIdSchema,
  deployId: DeployIdSchema,
  projectId: z.string(),
  environmentKey: EnvironmentKeySchema,
  trigger: SmokeTriggerSchema,
  state: SmokeRunStateSchema,
  startedAt: iso,
  finishedAt: iso.nullable(),
  passed: count,
  failed: count,
  errors: count,
  skipped: count,
});

export const SmokeRunSchema = z.object({
  ...SmokeRunSummarySchema.shape,
  checks: z.array(SmokeCheckResultSchema).max(SMOKE_CHECKS_MAX),
});

export const SmokeTimelineDataSchema = z.object({
  smokeRunId: SmokeRunIdSchema,
  deployId: DeployIdSchema,
  trigger: SmokeTriggerSchema,
  outcome: z.enum(['passed', 'failed', 'error']),
  passed: count,
  failed: count,
  errors: count,
  skipped: count,
  failedIds: z.array(SmokeCheckIdSchema).max(SMOKE_CHECKS_MAX),
});

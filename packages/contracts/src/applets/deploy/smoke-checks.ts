import { z } from 'zod';

import { hasControl } from '#contracts/text';

// Deploy Phase 4 plan §3.1.1 (2.36.0; DEPLOY-38): the smoke checks a recipe lists (its `smoke` key), apart from their
// runs (smoke.ts) so the recipe needs nothing of the run records. They join the recipe's approval: main's "Run a
// program?" box shows each one verbatim, and nothing runs unapproved.

export const SMOKE_CHECKS_MAX = 20;
export const SMOKE_TEXT_MAX_LENGTH = 4000;
export const SMOKE_NAME_MAX_LENGTH = 80;
export const SMOKE_CHECK_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

export const SMOKE_SCALAR_OPS = ['eq', 'ne', 'gt', 'lt'] as const;
export type SmokeScalarOp = (typeof SMOKE_SCALAR_OPS)[number];

/** `rows`: at least one row; `noRows`: none; a comparison: the first row's first column against `value`. */
export type DeploySmokeSqlExpect =
  'rows' | 'noRows' | { op: SmokeScalarOp; value: string | number | boolean };

export type DeploySmokeCheck =
  | { id: string; name: string; kind: 'sql'; sql: string; expect: DeploySmokeSqlExpect }
  | { id: string; name: string; kind: 'code'; code: string; expect: 'noException' | 'truthy' };

export interface DeploySmoke {
  checks: DeploySmokeCheck[];
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Text a check runs: newlines and tabs, no other control character. */
const checkText = z
  .string()
  .min(1)
  .max(SMOKE_TEXT_MAX_LENGTH)
  .refine((text) => !hasControl(text.replace(/[\n\t]/g, ' ')), 'No control characters but newline and tab');

export const SmokeCheckIdSchema = z.string().regex(SMOKE_CHECK_ID_PATTERN);
export const SmokeCheckNameSchema = z
  .string()
  .min(1)
  .max(SMOKE_NAME_MAX_LENGTH)
  .refine((text) => !hasControl(text), 'One line of text');

export const SmokeScalarOpSchema = z.enum(SMOKE_SCALAR_OPS);
export const DeploySmokeSqlExpectSchema = z.union([
  z.enum(['rows', 'noRows']),
  z
    .strictObject({ op: SmokeScalarOpSchema, value: z.union([z.string().max(200), z.number(), z.boolean()]) })
    .refine(
      (expect) => (expect.op !== 'gt' && expect.op !== 'lt') || typeof expect.value === 'number',
      'gt and lt compare numbers',
    ),
]);

export const DeploySmokeCheckSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    id: SmokeCheckIdSchema,
    name: SmokeCheckNameSchema,
    kind: z.literal('sql'),
    sql: checkText,
    expect: DeploySmokeSqlExpectSchema.default('rows'),
  }),
  z.strictObject({
    id: SmokeCheckIdSchema,
    name: SmokeCheckNameSchema,
    kind: z.literal('code'),
    code: checkText,
    expect: z.enum(['noException', 'truthy']).default('noException'),
  }),
]);

export const DeploySmokeSchema = z.strictObject({
  checks: z
    .array(DeploySmokeCheckSchema)
    .min(1)
    .max(SMOKE_CHECKS_MAX)
    .refine((checks) => new Set(checks.map((check) => check.id)).size === checks.length, 'Each id once'),
});

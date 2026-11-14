import { z } from 'zod';

import { event, method, NoParams, VoidResult } from './catalog';
import { SuiteErrorSchema } from './errors';
import { ExplainPlanWithoutRawSchema } from './explain';
import { utf8Text } from './text';

// WPs 5.16 and 5.17 (2.42.0, 02 §5.as; plan `.superpowers/plans/2026-10-29-wp-5.16-5.17-ai.md` §5.1): AI providers
// that bring the user's own key, each connection's opt-in, the exact context the user sees, and completions. The
// switch, the providers, their keys and each connection's access are held by the core, never in settings or on a
// connection, so no import, duplicate, URL or sync can turn them on. A key goes in once, in `ai.providers.setKey`, and
// never comes back: a provider says only `hasKey`. The AI has no tools and runs nothing: its answer is text, and SQL
// the user accepts from it runs with the safety origin `ai`.

export const AI_PROVIDER_KINDS = ['anthropic', 'openaiCompatible'] as const;
export type AiProviderKind = (typeof AI_PROVIDER_KINDS)[number];

/** Ask (generate), Explain query, Fix error and Why is this slow? (plan §3.3.2). */
export const AI_TASKS = ['generate', 'explainQuery', 'fixError', 'explainPlan'] as const;
export type AiTask = (typeof AI_TASKS)[number];

/**
 * The parts of a context, each listed in the preview with its size. 2.71.0: a pull request's title and body, its changed
 * file names and a session's step titles, which review.steps.suggest sends (review Phase 3 plan §3.2.4).
 */
export const AI_PART_KINDS = [
  'instructions',
  'prompt',
  'sql',
  'error',
  'plan',
  'schema',
  'rows',
  'pullRequest',
  'files',
  'steps',
] as const;
export type AiPartKind = (typeof AI_PART_KINDS)[number];

/**
 * Why a context can't be sent (`AiContextPreview.blocked`; `aiDisabled` is also `ai.complete`'s UNSUPPORTED
 * `data.blocked`). `noKey`: an Anthropic provider without a key (an OpenAI-compatible one may need none); `noModel`:
 * a provider whose model is empty, so nothing is sent until the user picks one; `needsConfirm`: the connection became protected after its opt-in; `protectedRows`: rows from a protected
 * connection; `tooLarge`: the SQL and the error alone pass `ai.maxContextTokens`.
 */
export const AI_BLOCKED = [
  'aiDisabled',
  'noProvider',
  'noKey',
  'noModel',
  'noAccess',
  'needsConfirm',
  'protectedRows',
  'tooLarge',
] as const;
export type AiBlocked = (typeof AI_BLOCKED)[number];

/**
 * `data.reason` of an INVALID_INPUT from `ai.*`. `staleContext`: a hash that is unknown, used, expired, another
 * window's, or whose provider's kind, base URL or model changed since; `insecureUrl`: a base URL that isn't `https`,
 * or `http` to loopback; `resultMismatch` and `planMismatch`: rows or a plan from another connection than the request's.
 */
export const AI_REASONS = [
  'nameMismatch',
  'staleContext',
  'busy',
  'insecureUrl',
  'resultMismatch',
  'planMismatch',
] as const;
export type AiReason = (typeof AI_REASONS)[number];

/** Rows a request may attach from a result. */
export const AI_ROWS_MAX = 20;
export const AI_PROMPT_MAX_BYTES = 8 * 1024;
export const AI_SQL_MAX_BYTES = 100 * 1024;
/** An error's message and hint, each; the core sends at most 2 KiB of them (plan §3.3.2). */
export const AI_ERROR_TEXT_MAX_BYTES = 16 * 1024;
/** A plan's JSON as a request carries it; the core sends at most 32 KiB of it. */
export const AI_PLAN_MAX_BYTES = 512 * 1024;
export const AI_KEY_MAX = 4096;
export const AI_MODELS_MAX = 500;
export const AI_PROVIDER_NAME_MAX = 64;
export const AI_BASE_URL_MAX_BYTES = 2048;
export const AI_MODEL_MAX_BYTES = 200;
/** One `ai.delta`'s text. */
export const AI_DELTA_MAX_BYTES = 64 * 1024;
/**
 * A preview's `system` and `user` text, each. The largest context `ai.maxContextTokens` allows is about 600,000 bytes
 * (200,000 tokens of 3 bytes).
 */
export const AI_CONTEXT_MAX_BYTES = 1024 * 1024;
export const AI_RUN_ID_MAX = 128;

export const AiProviderKindSchema = z.enum(AI_PROVIDER_KINDS);
export const AiTaskSchema = z.enum(AI_TASKS);
export const AiPartKindSchema = z.enum(AI_PART_KINDS);
export const AiBlockedSchema = z.enum(AI_BLOCKED);
export const AiReasonSchema = z.enum(AI_REASONS);

const id = z.string().min(1).max(64);
const connectionId = z.string().min(1).max(256);
const name = z.string().min(1).max(AI_PROVIDER_NAME_MAX);
const baseUrl = utf8Text(AI_BASE_URL_MAX_BYTES, 'A base URL').min(1);
const model = utf8Text(AI_MODEL_MAX_BYTES, 'A model name');
const runId = z.string().min(1).max(AI_RUN_ID_MAX);

/** A key as `setKey` takes it: printable ASCII without spaces, so no header can be split (plan §3.1.3). */
export const AiKeySchema = z
  .string()
  .min(1)
  .max(AI_KEY_MAX)
  .regex(/^[\x21-\x7e]+$/, 'A key is printable ASCII without spaces');

/**
 * `local`: the base URL's host is loopback, so the UI names the host and port it is sent to. Strict, as every shape
 * that carries a provider is, so a leaked `key` field fails validation rather than reaching the renderer.
 */
export const AiProviderSchema = z.strictObject({
  id,
  kind: AiProviderKindSchema,
  name,
  baseUrl,
  model,
  hasKey: z.boolean(),
  local: z.boolean(),
});
export type AiProvider = z.infer<typeof AiProviderSchema>;

/** What `ai.providers.save` takes: no `id` adds one. Changing `kind` or `baseUrl` clears the key. */
export const AiProviderDraftSchema = z.strictObject({
  id: id.optional(),
  kind: AiProviderKindSchema,
  name,
  baseUrl,
  model,
});
export type AiProviderDraft = z.infer<typeof AiProviderDraftSchema>;

export const AiStatusSchema = z.strictObject({
  enabled: z.boolean(),
  defaultProviderId: id.nullable(),
  providers: z.array(AiProviderSchema),
});
export type AiStatus = z.infer<typeof AiStatusSchema>;

/** An opted-in connection. `needsConfirm`: it has become protected since, and its context is blocked until confirmed. */
export const AiAccessSchema = z.object({
  connectionId,
  needsConfirm: z.boolean(),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type AiAccess = z.infer<typeof AiAccessSchema>;

export const AiErrorInputSchema = z.strictObject({
  message: utf8Text(AI_ERROR_TEXT_MAX_BYTES, 'An error message').min(1),
  hint: utf8Text(AI_ERROR_TEXT_MAX_BYTES, 'A hint').nullable(),
  engineCode: z.string().max(64).nullable(),
  position: z.number().int().nonnegative().nullable(),
});

const planJsonFits = (plan: unknown): boolean =>
  new TextEncoder().encode(JSON.stringify(plan)).length <= AI_PLAN_MAX_BYTES;

/** What each task needs (plan §3.3.2): a typed prompt to generate, the statement to explain or fix, the error, the plan. */
function taskProblem(request: {
  task: AiTask;
  prompt: string;
  sql: string | null;
  error: unknown;
  plan: unknown;
  rows: unknown;
}): string | null {
  if (request.task === 'generate' && request.prompt.trim() === '') return 'Ask needs a prompt';
  if (request.task !== 'generate' && request.sql === null) return 'This task needs the statement';
  if (request.task === 'fixError' && request.error === null) return 'Fix error needs the error';
  if (request.task === 'explainPlan' && request.plan === null) return 'Why is this slow? needs the plan';
  if (request.task !== 'generate' && request.rows !== null) return 'Only Ask attaches rows';
  return null;
}

/**
 * What the renderer asks for; the core builds the context from it, from opted-in connections only. `providerId` null
 * is the default provider; `connectionId` null is a tab without a connection, whose context has no schema and no rows.
 * Rows are named by result, never sent from the renderer. A plan is WP 5.9's normalised plan without `raw`.
 */
export const AiRequestSchema = z
  .strictObject({
    providerId: id.nullable(),
    task: AiTaskSchema,
    prompt: utf8Text(AI_PROMPT_MAX_BYTES, 'A prompt'),
    connectionId: connectionId.nullable(),
    database: z.string().max(256).nullable(),
    schema: z.string().max(256).nullable(),
    sql: utf8Text(AI_SQL_MAX_BYTES, 'The SQL').nullable(),
    error: AiErrorInputSchema.nullable(),
    plan: ExplainPlanWithoutRawSchema.refine(
      planJsonFits,
      `A plan may be at most ${AI_PLAN_MAX_BYTES} bytes`,
    ).nullable(),
    rows: z
      .strictObject({ resultId: z.string().min(1).max(256), count: z.number().int().min(1).max(AI_ROWS_MAX) })
      .nullable(),
  })
  .superRefine((request, ctx) => {
    const problem = taskProblem(request);
    if (problem !== null) ctx.addIssue({ code: 'custom', message: problem, path: ['task'] });
  });
export type AiRequest = z.infer<typeof AiRequestSchema>;

/** One part of the context: its UTF-8 size as sent, how many tables or rows it holds, and whether it was cut. */
export const AiContextPartSchema = z.object({
  kind: AiPartKindSchema,
  bytes: z.number().int().nonnegative(),
  count: z.number().int().nonnegative().nullable(),
  truncated: z.boolean(),
});
export type AiContextPart = z.infer<typeof AiContextPartSchema>;

/**
 * What `ai.context` built: the exact `system` and `user` text `ai.complete` sends for this hash, for whom and how big.
 * `needsReview`: show it before sending (rows attached, or the first send for this connection to this provider host).
 */
export const AiContextPreviewSchema = z.object({
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  provider: z.strictObject({ id, name, host: z.string().max(256), local: z.boolean() }).nullable(),
  model: model.nullable(),
  system: utf8Text(AI_CONTEXT_MAX_BYTES, 'The system text'),
  user: utf8Text(AI_CONTEXT_MAX_BYTES, 'The user text'),
  parts: z.array(AiContextPartSchema).max(AI_PART_KINDS.length),
  estimatedTokens: z.number().int().nonnegative(),
  needsReview: z.boolean(),
  blocked: AiBlockedSchema.nullable(),
});
export type AiContextPreview = z.infer<typeof AiContextPreviewSchema>;

export const AiUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});
export type AiUsage = z.infer<typeof AiUsageSchema>;

const models = z.array(utf8Text(AI_MODEL_MAX_BYTES, 'A model name')).max(AI_MODELS_MAX);
const byId = z.strictObject({ id });

export const AI_METHODS = {
  'ai.status': method(NoParams, AiStatusSchema, '5.16'),
  // Off aborts every run, revokes every provider's egress rule and forgets every stored context; providers, keys and
  // access stay.
  'ai.setEnabled': method(z.strictObject({ enabled: z.boolean() }), AiStatusSchema, '5.16'),
  // INVALID_INPUT `insecureUrl`. The first provider saved becomes the default.
  'ai.providers.save': method(z.strictObject({ provider: AiProviderDraftSchema }), AiProviderSchema, '5.16'),
  'ai.providers.remove': method(byId, VoidResult, '5.16'),
  // null removes the key.
  'ai.providers.setKey': method(
    z.strictObject({ id, key: AiKeySchema.nullable() }),
    AiProviderSchema,
    '5.16',
  ),
  'ai.providers.setDefault': method(byId, AiStatusSchema, '5.16'),
  // Lists the models: a provider that lists none (404) is `{ ok: true, models: [] }`. Network calls, so this, models
  // and complete refuse while AI is off.
  'ai.providers.test': method(
    byId,
    z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), models }),
      z.object({ ok: z.literal(false), error: SuiteErrorSchema }),
    ]),
    '5.16',
  ),
  'ai.providers.models': method(byId, z.object({ models }), '5.16'),
  'ai.access.list': method(NoParams, z.array(AiAccessSchema), '5.16'),
  // Turning a protected connection on needs `confirmName` equal to its name (INVALID_INPUT `nameMismatch`). Off
  // answers null.
  'ai.access.set': method(
    z.strictObject({ connectionId, enabled: z.boolean(), confirmName: z.string().max(256).optional() }),
    AiAccessSchema.nullable(),
    '5.16',
  ),
  'ai.context': method(z.strictObject({ request: AiRequestSchema }), AiContextPreviewSchema, '5.16'),
  // Sends exactly the stored context, once. INVALID_INPUT `staleContext` or `busy`; UNSUPPORTED with
  // `data.blocked: 'aiDisabled'` while off. Events follow the answer: `ai.delta`, then exactly one `ai.finished`.
  'ai.complete': method(
    z.strictObject({ contextHash: z.string().regex(/^[0-9a-f]{64}$/) }),
    z.object({ runId }),
    '5.16',
  ),
  // NOT_FOUND for a run another window owns.
  'ai.cancel': method(z.strictObject({ runId }), VoidResult, '5.16'),
} as const;

export const AI_EVENTS = {
  // Also sent when a connection's access changes.
  'ai.changed': event(AiStatusSchema, 'broadcast'),
  'ai.delta': event(z.object({ runId, text: utf8Text(AI_DELTA_MAX_BYTES, 'A delta') }), 'origin'),
  'ai.finished': event(
    z.object({
      runId,
      status: z.enum(['ok', 'error', 'cancelled']),
      error: SuiteErrorSchema.nullable(),
      usage: AiUsageSchema.nullable(),
      // More than 256 KiB of answer text stopped the stream.
      truncated: z.boolean(),
    }),
    'origin',
  ),
} as const;

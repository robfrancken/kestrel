import { z } from 'zod';

import { CodeBindingSchema } from './events';
import { utf8Text } from '#contracts/text';

// Query-lens design §4.3: code.queries.inline fills a captured query's bindings in as literals, for Explain.

export type CodeInlineReason = 'namedPlaceholders' | 'placeholderCount' | 'unsupportedValue' | 'verifyFailed';

/**
 * The SQL with its values filled in, or the original SQL and why not. `position` is there only when the call passed
 * one: an offset in the call's SQL, mapped into the returned SQL.
 */
export type CodeInlineResult =
  | { sql: string; inlined: true; position?: number }
  | { sql: string; inlined: false; reason: CodeInlineReason; position?: number };

const CODE_INLINE_SQL_MAX_BYTES = 1_048_576;
const CODE_INLINE_BINDINGS_MAX = 100_000;
const offset = z.number().int().nonnegative();

export const CodeInlineReasonSchema = z.enum([
  'namedPlaceholders',
  'placeholderCount',
  'unsupportedValue',
  'verifyFailed',
]);

export const CodeInlineParamsSchema = z.object({
  connectionId: z.string(),
  sql: utf8Text(CODE_INLINE_SQL_MAX_BYTES, 'SQL'),
  bindings: z.array(CodeBindingSchema).max(CODE_INLINE_BINDINGS_MAX),
  // beyond spec §7: hand-off #2 (amendment 5) opens the failing SQL at its error.
  position: offset.optional(),
});

export const CodeInlineResultSchema = z.discriminatedUnion('inlined', [
  z.object({ sql: z.string(), inlined: z.literal(true), position: offset.optional() }),
  z.object({
    sql: z.string(),
    inlined: z.literal(false),
    reason: CodeInlineReasonSchema,
    position: offset.optional(),
  }),
]);

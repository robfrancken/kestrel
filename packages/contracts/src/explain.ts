import { z } from 'zod';

import { EngineIdSchema, type EngineId } from './drivers';
import { ObjectRefSchema, type ObjectRef } from './objects';
import { utf8Text } from './text';

// WP 4.1 for WP 5.9 (Visual EXPLAIN) and 5.10 (the plan of a running statement). A driver returns the plan normalised
// to these types and the core adds the highlights. Query lens amendment 3: `explain.plan` runs the statement only when
// the caller passes `analyze: true`, and nothing remembers that choice.

/** The statement `explain.plan` takes: one, in UTF-8. */
export const EXPLAIN_SQL_MAX_BYTES = 1024 * 1024;
/** The engine's own plan text kept in `raw`. */
export const EXPLAIN_RAW_MAX_BYTES = 4 * 1024 * 1024;
/** Nodes in one plan; a bigger one is cut and marked `truncated`. */
export const EXPLAIN_MAX_NODES = 10_000;

export const EXPLAIN_HIGHLIGHT_KINDS = ['seqScanLarge', 'estimateMiss', 'sortSpill', 'manyLoops'] as const;
export type ExplainHighlightKind = (typeof EXPLAIN_HIGHLIGHT_KINDS)[number];

export interface ExplainNode {
  id: string;
  type: string; // the engine's node name: 'Seq Scan', 'Hash Join', 'SCAN', …
  relation: ObjectRef | null;
  detail: string | null;
  estimatedRows: number | null;
  actualRows: number | null; // ANALYZE only
  loops: number | null;
  startupCost: number | null;
  totalCost: number | null;
  actualTimeMs: number | null;
  buffers: { hit: number; read: number; written: number } | null;
  spilled: boolean | null;
  extra: Record<string, string | number | boolean | null>; // engine-specific properties, shown as they come
  children: ExplainNode[];
}

export interface ExplainHighlight {
  nodeId: string;
  kind: ExplainHighlightKind;
  ratio: number | null; // estimateMiss: actual ÷ estimated rows
}

export interface ExplainPlan {
  engine: EngineId;
  analyzed: boolean;
  root: ExplainNode;
  planningMs: number | null;
  executionMs: number | null;
  raw: { format: 'json' | 'text'; text: string }; // at most EXPLAIN_RAW_MAX_BYTES
  highlights: ExplainHighlight[];
  truncated: boolean; // the plan had more than EXPLAIN_MAX_NODES nodes
}

const count = z.number().nonnegative().nullable();

export const ExplainNodeSchema: z.ZodType<ExplainNode> = z.lazy(() =>
  z.object({
    id: z.string().min(1),
    type: z.string(),
    relation: ObjectRefSchema.nullable(),
    detail: z.string().nullable(),
    estimatedRows: count,
    actualRows: count,
    loops: count,
    startupCost: count,
    totalCost: count,
    actualTimeMs: count,
    buffers: z
      .object({
        hit: z.number().nonnegative(),
        read: z.number().nonnegative(),
        written: z.number().nonnegative(),
      })
      .nullable(),
    spilled: z.boolean().nullable(),
    extra: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
    children: z.array(ExplainNodeSchema),
  }),
);

export const ExplainHighlightSchema = z.object({
  nodeId: z.string().min(1),
  kind: z.enum(EXPLAIN_HIGHLIGHT_KINDS),
  ratio: z.number().nullable(),
});

function nodeCount(node: ExplainNode): number {
  let total = 0;
  const stack = [node];
  for (let next = stack.pop(); next; next = stack.pop()) {
    total++;
    stack.push(...next.children);
  }
  return total;
}

export const ExplainPlanSchema = z
  .object({
    engine: EngineIdSchema,
    analyzed: z.boolean(),
    root: ExplainNodeSchema,
    planningMs: count,
    executionMs: count,
    raw: z.object({ format: z.enum(['json', 'text']), text: utf8Text(EXPLAIN_RAW_MAX_BYTES, 'A raw plan') }),
    highlights: z.array(ExplainHighlightSchema),
    truncated: z.boolean(),
  })
  .refine((plan) => nodeCount(plan.root) <= EXPLAIN_MAX_NODES, {
    message: `A plan may have at most ${EXPLAIN_MAX_NODES} nodes`,
    path: ['root'],
  });

/** `explain.plan`'s statement. */
export const ExplainSqlSchema = utf8Text(EXPLAIN_SQL_MAX_BYTES, 'The statement').min(1);

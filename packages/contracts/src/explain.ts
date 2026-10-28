import { z } from 'zod';

import { EngineIdSchema, type EngineId } from './drivers';
import { ObjectRefSchema, type ObjectRef } from './objects';
import { chosenFileExportSchema } from './paths';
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
/** How deep a plan nests (the root is depth 1). The schema is built this deep and no deeper, so a hostile driver's
 *  answer can't exhaust the stack while it is checked. */
export const EXPLAIN_MAX_DEPTH = 64;
export const EXPLAIN_NODE_ID_MAX_LENGTH = 64;

export const EXPLAIN_HIGHLIGHT_KINDS = ['seqScanLarge', 'estimateMiss', 'sortSpill', 'manyLoops'] as const;
export type ExplainHighlightKind = (typeof EXPLAIN_HIGHLIGHT_KINDS)[number];

/**
 * One step of a plan. Rows are per loop, as engines report them; `actualTimeMs` is inclusive, over all loops; costs are
 * in the engine's own units and mean nothing across engines; `buffers` are block counts. A driver sets
 * `relation.connectionId` to `''` and the core fills it in.
 */
export interface ExplainNode {
  id: string;
  type: string; // the engine's node name: 'Seq Scan', 'Hash Join', 'SCAN', …
  relation: ObjectRef | null;
  detail: string | null;
  estimatedRows: number | null; // per loop
  actualRows: number | null; // per loop; ANALYZE only
  loops: number | null;
  startupCost: number | null; // the engine's units
  totalCost: number | null;
  actualTimeMs: number | null; // inclusive, over all loops
  buffers: { hit: number; read: number; written: number } | null; // blocks
  spilled: boolean | null;
  // Reads the whole table: a Seq Scan, MySQL's ALL or table scan, SQLite's SCAN without an index. The driver sets it,
  // so the core's seqScanLarge highlight works for every driver without knowing node names. null = can't tell.
  fullScan: boolean | null;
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
  // Drivers return the whole tree and the core cuts it: nodes past EXPLAIN_MAX_NODES or EXPLAIN_MAX_DEPTH, or raw text
  // past EXPLAIN_RAW_MAX_BYTES, were cut.
  truncated: boolean;
}

const count = z.number().nonnegative().nullable();

const nodeId = z.string().min(1).max(EXPLAIN_NODE_ID_MAX_LENGTH);

const nodeFields = {
  id: nodeId,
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
  fullScan: z.boolean().nullable(),
  extra: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
};

/** A node schema whose children nest at most `levels` more deep: no lazy recursion, so checking is bounded. */
function nodeSchema(levels: number): z.ZodType<ExplainNode> {
  return z.object({
    ...nodeFields,
    children: levels === 0 ? z.array(z.never()).max(0) : z.array(nodeSchema(levels - 1)),
  });
}

export const ExplainNodeSchema: z.ZodType<ExplainNode> = nodeSchema(EXPLAIN_MAX_DEPTH - 1);

export const ExplainHighlightSchema = z.object({
  nodeId,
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

const planFields = {
  engine: EngineIdSchema,
  analyzed: z.boolean(),
  root: ExplainNodeSchema,
  planningMs: count,
  executionMs: count,
  highlights: z.array(ExplainHighlightSchema),
  truncated: z.boolean(),
};

const nodeCap = {
  check: (plan: { root: ExplainNode }) => nodeCount(plan.root) <= EXPLAIN_MAX_NODES,
  message: { message: `A plan may have at most ${EXPLAIN_MAX_NODES} nodes`, path: ['root'] },
};

export const ExplainPlanSchema = z
  .object({
    ...planFields,
    raw: z.object({ format: z.enum(['json', 'text']), text: utf8Text(EXPLAIN_RAW_MAX_BYTES, 'A raw plan') }),
  })
  .refine(nodeCap.check, nodeCap.message);

/**
 * A plan without the engine's own text (WP 5.16, 2.42.0): the normalised tree an AI request may carry. Strict, so a
 * plan that still has `raw` is refused rather than quietly stripped.
 */
export const ExplainPlanWithoutRawSchema = z.strictObject(planFields).refine(nodeCap.check, nodeCap.message);
export type ExplainPlanWithoutRaw = Omit<ExplainPlan, 'raw'>;

/** `explain.plan`'s statement. */
export const ExplainSqlSchema = utf8Text(EXPLAIN_SQL_MAX_BYTES, 'The statement').min(1);

/** What `explain.export` writes: the plan as JSON, or the flame graph as SVG or PNG (WP 5.9). */
export const EXPLAIN_EXPORT_FORMATS = ['json', 'svg', 'png'] as const;
export type ExplainExportFormat = (typeof EXPLAIN_EXPORT_FORMATS)[number];
/**
 * `explain.export`'s `data` in UTF-8. A PNG's is its base64, so the image itself is at most 9 MiB. Either way the
 * request stays under one message's 16 MB (spec 02 §4.5).
 */
export const EXPLAIN_EXPORT_MAX_BYTES = 12 * 1024 * 1024;

/**
 * `explain.export`'s params. `path` is one the user chose in main's save dialog, and its extension names `format`;
 * a PNG's `data` is base64. The file holds no row data: a plan has none.
 */
export interface ExplainExport {
  path: string;
  format: ExplainExportFormat;
  data: string;
}

export const ExplainExportSchema = chosenFileExportSchema(
  EXPLAIN_EXPORT_FORMATS,
  EXPLAIN_EXPORT_MAX_BYTES,
  'An exported plan',
);

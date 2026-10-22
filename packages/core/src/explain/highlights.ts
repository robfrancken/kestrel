import type { ExplainHighlight, ExplainHighlightKind, ExplainNode, ExplainPlan } from '@suite/contracts';

import { relationKey } from './relations';
import { walk } from './tree';

// The plan's highlights (WP 5.9 plan §2.4, Task E1; AC3): the usual problems, flagged by the core so every driver
// gets them without the core knowing its node names.

export const SEQ_SCAN_LARGE_ROWS = 10_000;
export const ESTIMATE_MISS_MIN_ROWS = 100;
export const MANY_LOOPS = 1_000;

export interface HighlightOptions {
  /** `explain.estimateMissFactor`. */
  estimateMissFactor: number;
  /** Relation sizes, by `relationKey`. */
  relationRows: ReadonlyMap<string, number>;
}

/** A full scan of at least SEQ_SCAN_LARGE_ROWS rows: the relation's size where known, else the node's own rows. */
function seqScanLarge(node: ExplainNode, relationRows: ReadonlyMap<string, number>): boolean {
  if (node.fullScan !== true) return false;
  const own = Math.max(node.estimatedRows ?? 0, node.actualRows ?? 0) * (node.loops ?? 1);
  const size = node.relation ? relationRows.get(relationKey(node.relation)) : undefined;
  return (size ?? own) >= SEQ_SCAN_LARGE_ROWS;
}

/** Actual ÷ estimated rows when ANALYZE missed by `factor` or more either way, on at least ESTIMATE_MISS_MIN_ROWS. */
function estimateMiss(node: ExplainNode, factor: number): number | null {
  const { estimatedRows: estimated, actualRows: actual } = node;
  if (estimated === null || actual === null || Math.max(estimated, actual) < ESTIMATE_MISS_MIN_ROWS)
    return null;
  const ratio = actual / Math.max(estimated, 1);
  return ratio >= factor || ratio <= 1 / factor ? ratio : null;
}

/** The plan's highlights in pre-order, each node's in EXPLAIN_HIGHLIGHT_KINDS order. */
export function highlights(plan: ExplainPlan, opts: HighlightOptions): ExplainHighlight[] {
  const found: ExplainHighlight[] = [];
  walk(plan.root, (node, parent) => {
    const add = (kind: ExplainHighlightKind, ratio: number | null = null) =>
      found.push({ nodeId: node.id, kind, ratio });
    if (seqScanLarge(node, opts.relationRows)) add('seqScanLarge');
    const miss = plan.analyzed ? estimateMiss(node, opts.estimateMissFactor) : null;
    if (miss !== null) add('estimateMiss', miss);
    if (node.spilled === true) add('sortSpill');
    // Only where the loops start: a subtree that repeats with its parent is flagged once, at its top.
    if (node.loops !== null && node.loops >= MANY_LOOPS && node.loops > (parent?.loops ?? 1))
      add('manyLoops');
  });
  return found;
}

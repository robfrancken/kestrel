import type { ExplainNode, ExplainPlan, ObjectRef } from '@suite/contracts';

import { allNodes, amountOf, measureOf, selfAmount, selfTimeMs } from './model';

// The plan's statistics (WP 5.9 plan Task F2b), as pgAdmin shows them: per step type and per table, the slowest first
// (by self time; without ANALYZE, by count).

export interface NodeTypeStat {
  type: string;
  count: number;
  /** The steps' own time added up; null without ANALYZE. */
  selfMs: number | null;
  /** Their own part of the plan's time (without ANALYZE, of its cost), from 0 to 1. */
  share: number;
}

export interface TableStat {
  relation: ObjectRef;
  scans: number;
  fullScans: number;
  selfMs: number | null;
  /** Rows read: per loop times loops, actual under ANALYZE and estimated otherwise; null when the engine gave none. */
  rows: number | null;
}

/** A running total that stays null until something is known. */
const addUp = (sum: number | null, value: number | null): number | null =>
  value === null ? sum : (sum ?? 0) + value;

function slowestFirst<T extends { selfMs: number | null }>(stats: T[], count: (stat: T) => number): T[] {
  return stats.sort((a, b) => (b.selfMs ?? 0) - (a.selfMs ?? 0) || count(b) - count(a));
}

export function byNodeType(plan: ExplainPlan): NodeTypeStat[] {
  const measure = measureOf(plan, 'time');
  const whole = amountOf(plan.root, measure);
  const byType = new Map<string, NodeTypeStat>();
  for (const node of allNodes(plan.root)) {
    const stat = byType.get(node.type) ?? { type: node.type, count: 0, selfMs: null, share: 0 };
    stat.count++;
    stat.selfMs = addUp(stat.selfMs, selfTimeMs(node));
    if (whole > 0) stat.share += selfAmount(node, measure) / whole;
    byType.set(node.type, stat);
  }
  return slowestFirst([...byType.values()], (stat) => stat.count);
}

const tableKey = (ref: ObjectRef): string => JSON.stringify([ref.database, ref.schema, ref.name]);

function rowsRead(node: ExplainNode, analyzed: boolean): number | null {
  const perLoop = analyzed ? node.actualRows : node.estimatedRows;
  return perLoop === null ? null : perLoop * (node.loops ?? 1);
}

export function byTable(plan: ExplainPlan): TableStat[] {
  const byRelation = new Map<string, TableStat>();
  for (const node of allNodes(plan.root)) {
    if (!node.relation) continue;
    const key = tableKey(node.relation);
    const stat = byRelation.get(key) ?? {
      relation: node.relation,
      scans: 0,
      fullScans: 0,
      selfMs: null,
      rows: null,
    };
    stat.scans++;
    if (node.fullScan === true) stat.fullScans++;
    stat.selfMs = addUp(stat.selfMs, selfTimeMs(node));
    stat.rows = addUp(stat.rows, rowsRead(node, plan.analyzed));
    byRelation.set(key, stat);
  }
  return slowestFirst([...byRelation.values()], (stat) => stat.scans);
}

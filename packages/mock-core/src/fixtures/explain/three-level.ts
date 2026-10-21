import type { ExplainHighlight, ExplainNode, ObjectRef } from '@suite/contracts';

import type { MockEngine } from '../engines';
import { planNode } from './nodes';

// The plan the Plan sub-tab is built against (WP 5.9 plan §3.2), in three levels and each engine's own node names: a
// sort (or the write) over a nested loop that joins a full scan of the statement's table to an index lookup. Under
// ANALYZE it carries one highlight of each kind, as the core's rules (5.9 plan §2.4) would find them; planned only,
// just the large full scan. The highlights are written here, not computed: the mock has no rules of its own.

const NAMES: Record<MockEngine, { read: string; write: string; join: string; scan: string; lookup: string }> =
  {
    postgres: {
      read: 'Sort',
      write: 'ModifyTable',
      join: 'Nested Loop',
      scan: 'Seq Scan',
      lookup: 'Index Scan',
    },
    mysql: {
      read: 'Sort',
      write: 'Update',
      join: 'Nested loop inner join',
      scan: 'Table scan',
      lookup: 'Single-row index lookup',
    },
    mariadb: { read: 'filesort', write: 'Update', join: 'nested_loop', scan: 'ALL', lookup: 'eq_ref' },
    sqlite: {
      read: 'USE TEMP B-TREE FOR ORDER BY',
      write: 'SCAN',
      join: 'QUERY PLAN',
      scan: 'SCAN',
      lookup: 'SEARCH',
    },
  };

/** The large table's scan matches its estimate; the join's estimate misses by 40×, so the lookup loops 4,800 times. */
const JOINED = 4_800;

export function threeLevelPlan(input: {
  engine: MockEngine;
  table: string;
  write: boolean;
  analyzed: boolean;
  relation: (name: string) => ObjectRef;
}): { root: ExplainNode; highlights: ExplainHighlight[] } {
  const { analyzed, write } = input;
  const names = NAMES[input.engine];
  const scan = planNode(
    {
      id: 'n3',
      type: names.scan,
      relation: input.relation(input.table),
      detail: "Filter: (status = 'paid')",
      fullScan: true,
    },
    { estimatedRows: 50_000, actualRows: 48_000, loops: 1, totalCost: 1_100, actualTimeMs: 22.4 },
    analyzed,
  );
  const lookup = planNode(
    {
      id: 'n4',
      type: names.lookup,
      relation: input.relation('customers'),
      detail: 'customers_pkey',
      extra: { 'Index Cond': '(id = customer_id)' },
    },
    { estimatedRows: 1, actualRows: 1, loops: JOINED, totalCost: 0.3, actualTimeMs: 30.1 },
    analyzed,
  );
  const join = planNode(
    { id: 'n2', type: names.join },
    { estimatedRows: 120, actualRows: JOINED, loops: 1, totalCost: 1_480, actualTimeMs: 58.6 },
    analyzed,
    [scan, lookup],
  );
  const root = planNode(
    { id: 'n1', type: write ? names.write : names.read, extra: write ? {} : { 'Sort Key': 'id' } },
    {
      estimatedRows: 120,
      actualRows: write ? 0 : JOINED,
      loops: 1,
      totalCost: 1_520,
      actualTimeMs: 61.2,
      spilled: !write,
    },
    analyzed,
    [join],
  );
  const large: ExplainHighlight = { nodeId: 'n3', kind: 'seqScanLarge', ratio: null };
  if (!analyzed) return { root, highlights: [large] };
  return {
    root,
    highlights: [
      ...(write ? [] : [{ nodeId: 'n1', kind: 'sortSpill' as const, ratio: null }]),
      { nodeId: 'n2', kind: 'estimateMiss', ratio: JOINED / 120 },
      large,
      { nodeId: 'n4', kind: 'manyLoops', ratio: null },
    ],
  };
}

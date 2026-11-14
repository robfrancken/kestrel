import type { ExplainNode, ObjectRef } from '@suite/contracts';

import { SHOP_TABLES } from '../shop';
import { planNode } from './nodes';

// ?scenario=bigPlan (WP 5.9 plan §3.2): every plan has 5,000 nodes, four children to a node and seven levels deep, so
// the Plan sub-tab's tree has to virtualise. Internal nodes join or append; the leaves scan the shop tables in turn.

export const BIG_PLAN_NODES = 5_000;
const FAN_OUT = 4;
const INNER = ['Append', 'Hash Join', 'Nested Loop', 'Merge Join'];

export function bigPlan(input: { analyzed: boolean; relation: (name: string) => ObjectRef }): ExplainNode {
  // Children are built before their parents: node i's children are 4i + 1 … 4i + 4, so build from the last node back.
  const built: ExplainNode[] = new Array<ExplainNode>(BIG_PLAN_NODES);
  for (let i = BIG_PLAN_NODES - 1; i >= 0; i--) {
    const children: ExplainNode[] = [];
    for (let c = FAN_OUT * i + 1; c <= FAN_OUT * i + FAN_OUT && c < BIG_PLAN_NODES; c++)
      children.push(built[c]!);
    const rows = 10 + ((i * 37) % 990);
    const numbers = {
      estimatedRows: rows,
      actualRows: rows,
      loops: 1,
      totalCost: rows * 1.5,
      actualTimeMs: rows / 100,
    };
    const table = SHOP_TABLES[i % SHOP_TABLES.length]!.name;
    built[i] = planNode(
      children.length === 0
        ? { id: `n${i + 1}`, type: 'Seq Scan', relation: input.relation(table), fullScan: true }
        : { id: `n${i + 1}`, type: INNER[i % INNER.length]! },
      numbers,
      input.analyzed,
      children,
    );
  }
  return built[0]!;
}

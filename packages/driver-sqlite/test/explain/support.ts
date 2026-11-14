import type { ExplainNode } from '@suite/contracts';

// What the explain tests share: the statements whose plans raw/ holds (WP 5.9 plan, "PRs D1–D3"), on the conformance
// fixture's tables (the plan's four fixture queries, plus a compound query, subqueries and a CTE, for the nodes those
// four don't reach), and a walk over a plan's nodes.

export const EXPLAIN_QUERIES = {
  point: 'SELECT * FROM suite_customers WHERE id = 1',
  scan: "SELECT * FROM suite_big WHERE label = 'row 5'",
  join:
    'SELECT c.name, count(*) FROM suite_customers c JOIN suite_orders o ON o.customer_id = c.id ' +
    'GROUP BY c.name ORDER BY count(*) DESC',
  write: 'UPDATE suite_customers SET name = name WHERE id = 1',
  compound:
    'SELECT id FROM suite_customers UNION SELECT customer_id FROM suite_orders ' +
    'EXCEPT SELECT id FROM suite_big WHERE id > 5',
  subquery:
    'SELECT (SELECT max(total) FROM suite_orders o WHERE o.customer_id = c.id) FROM suite_customers c ' +
    'WHERE c.id IN (SELECT customer_id FROM suite_orders)',
  cte: 'WITH t AS MATERIALIZED (SELECT * FROM suite_big LIMIT 3) SELECT * FROM t, t AS t2',
} as const;

/** Every node, in pre-order. */
export function nodes(root: ExplainNode): ExplainNode[] {
  const found: ExplainNode[] = [];
  const stack = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    found.push(node);
    stack.push(...[...node.children].reverse());
  }
  return found;
}

/** `sqlite3.53-point.txt`: the capture of `query` on SQLite `version` (3.53.x). */
export const captureName = (version: string, query: string): string =>
  `sqlite${version.split('.').slice(0, 2).join('.')}-${query}.txt`;

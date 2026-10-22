import type { ExplainNode } from '@suite/contracts';

// What the explain tests share (WP 5.4 plan §2.10): the statements whose plans raw/ holds, on the conformance
// fixture's tables (setup-sql.ts), and a walk over a plan's nodes.

export const EXPLAIN_QUERIES = {
  scan: "SELECT * FROM suite_big WHERE label = 'row 5'",
  filter: 'SELECT id, email FROM suite_customers WHERE id > 1 AND name IS NOT NULL',
  join:
    'SELECT c.name, count(*) FROM suite_customers c JOIN suite_orders o ON o.customer_id = c.id ' +
    'GROUP BY c.name ORDER BY count(*) DESC',
  aggregate: 'SELECT id % 10 AS bucket, count(*), max(label) FROM suite_big GROUP BY bucket',
  cte: 'WITH t AS MATERIALIZED (SELECT * FROM suite_big LIMIT 3) SELECT * FROM t, t AS t2',
  write: 'UPDATE suite_customers SET name = name WHERE id = 1',
} as const;

export type ExplainQuery = keyof typeof EXPLAIN_QUERIES;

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

/** `duckdb1.5-join.txt` (plan) or `duckdb1.5-join.analyze.txt`: the capture of `query` on DuckDB `version` (`v1.5.6`). */
export const captureName = (version: string, query: ExplainQuery, analyzed: boolean): string =>
  `duckdb${version.replace(/^v/, '').split('.').slice(0, 2).join('.')}-${query}${analyzed ? '.analyze' : ''}.txt`;

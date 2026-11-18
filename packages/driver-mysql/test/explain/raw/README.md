# Raw MySQL and MariaDB plans

The servers' plans of the WP 5.9 plan's fixture queries, one file per server and query: `<server>-<query>[-analyze].txt`, the server's text as it came (`.txt`, so Prettier leaves it alone). `../../explain-normalize.test.ts` normalises each file and compares the result with `../golden/<same name>.plan.golden`.

| Server     | Plan only                   | `-analyze`                                      |
| ---------- | --------------------------- | ----------------------------------------------- |
| `mysql*`   | `EXPLAIN FORMAT=JSON <sql>` | `EXPLAIN ANALYZE FORMAT=TREE <sql>` (tree text) |
| `mariadb*` | `EXPLAIN FORMAT=JSON <sql>` | `ANALYZE FORMAT=JSON <sql>`                     |

| Query   | SQL (on the conformance fixture's tables)                                                                                           |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `point` | `SELECT * FROM suite_customers WHERE id = 1`                                                                                        |
| `scan`  | `SELECT * FROM suite_big WHERE payload = 'row 5'` (the MySQL fixture's `suite_big` names its text column `payload`, not `label`)    |
| `join`  | `SELECT c.name, count(*) FROM suite_customers c JOIN suite_orders o ON o.customer_id = c.id GROUP BY c.name ORDER BY count(*) DESC` |
| `write` | `UPDATE suite_customers SET name = name WHERE id = 1` (plan only)                                                                   |

**The files here were written by hand**, in the layout and with the keys MySQL 8.0 (JSON), MySQL 8.4 (tree) and MariaDB 11.8 print, because the Docker test environment was down when the normalisers were built. The dev run replaces them with the servers' own output, and adds the other servers (`mysql84`, `mysql9`, `mariadb1011`):

```sh
pnpm test:env:up
SUITE_CAPTURE_EXPLAIN=1 pnpm test:integration packages/driver-mysql/test/explain.integration.test.ts
pnpm test:unit packages/driver-mysql/test/explain-normalize.test.ts -u   # then review the golden/ diff
```

The integration test checks every plan from the real servers against `ExplainPlanSchema` either way.

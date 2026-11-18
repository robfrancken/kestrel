# Query plans

A query plan shows how the database would run one statement: the steps it takes, the tables it reads, and how many rows it expects at each step. Use it to find out why a query is slow, such as a full scan where you expected an index.

## Show a plan

Put the cursor on a statement in a query tab, then choose **Explain**: press <kbd>⌥⌘E</kbd> / <kbd>Ctrl+Alt+E</kbd>, or pick it from the query's **···** menu or the **Query** menu. The plan opens in a **Plan** tab beside the results. Nothing runs: the database only plans the statement.

<DocsScreenshot name="query-plan" alt="A query tab on prod-eu with a join of orders and customers, and its Plan tab: the tree of Sort, Nested Loop, Seq Scan and Index Scan steps with their tables and estimated rows, the Seq Scan on public.orders marked Full scan and selected, and its Step details beside the tree" caption="A query plan" light-only />

The line above the plan says whether it is an estimate (**Estimated, without running it**) or **Measured**, with the total time, and how many steps it has. One notice under it says where most of the time goes, in words; when that's a full scan, it says an index would help.

## Read the plan

- **Plan** shows the steps as a **Tree**, each leading with what it does in words ("Read every row of public.orders, keep status = 'paid'", "Join on c.id = o.customer_id", "Sort by ordered_at") with its rows, or as a **Flame graph**. The database's own step names, loops, times and costs are in **Step details** and the **Text** view. **Bars by** sizes the bars by **Time** or **Cost**; the step that costs most has an amber bar. The layout and the bars are in the plan's **···** menu.
- Steps with a likely problem are marked: **Full scan**, **Estimate off ×**_n_ (after **Run and time it**: the real row count was far from the database's guess), **Spilled to disk** and **Many loops**.
- Select a step to see everything about it in **Step details**, and **Open table** to open its table.
- **Text** shows the engine's own plan. **Steps by type** and **Steps by table**, in the **···** menu, add up the steps.

The **···** menu also copies and exports the plan as JSON, or the flame graph as an SVG or PNG image. The default layout, and how far off an estimate must be to be marked, are in **Settings → Query plans**.

## Run and time it

**Run and time it** (the database's `ANALYZE`) runs the statement for real, then shows the actual rows and time of each step next to the estimates. {brand} runs it through the connection's [safe mode](./safety.md) like the statement itself, and rolls it back afterwards. Sequences, tables that don't support transactions, and anything outside the database keep their changes.

With [AI](../guide/ai.md) on, **Ask AI why** on the plan's notice sends the statement and the plan on show to your AI provider, and says where the time goes and what to try. It runs nothing.

## Engines

| Engine                                                           | Plan | Run and time it |
| ---------------------------------------------------------------- | ---- | --------------- |
| PostgreSQL, CockroachDB, DuckDB, MySQL 8.0.18 and later, MariaDB | Yes  | Yes             |
| SQLite, libSQL / Turso, Amazon Redshift, MySQL before 8.0.18     | Yes  | No              |
| ClickHouse                                                       | Text | No              |

A statement with [parameters](./query-parameters.md) can't show a visual plan yet: use **Explain as text**, which asks for their values. A very large plan is cut at 10,000 steps, and says so.

# The query lens

Every run in a Laravel app shows the SQL queries it made on the [Queries](./runs.md#queries) tab. The query lens reads them for you: it marks the slow ones, the repeats and the N+1 loops, and shows in the editor which line made them. The **run levels** decide how much a run may change in the database, and **Explain** opens any query in {applet.database}, with its values filled in, to look at its plan.

## Badges and the summary

<DocsScreenshot name="code-lens" alt="The users scratchpad after User::all()->each(fn ($u) => $u->posts->count()); line 1 marked with a warning and 4 in the gutter, and the Queries tab with 4 queries · 2 duplicates (N+1 on posts) · 2 ms, the users query, and the N+1 group on posts opened to its three queries, each badged N+1" caption="An N+1 group on the Queries tab" />

At the top of the **Queries** tab, and in the status line, a summary sums up the run, such as `14 queries · 9 duplicates (N+1 on posts) · 1 slow · 63 ms`. The count and the time always show: the time is the time spent in queries, not the length of the run. The other parts show when there's something to count. A run keeps its first 1,000 queries; past that, the count reads `1000+` and the lens looks only at the queries it kept.

Each query can carry badges:

| Badge               | What it means                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **slow**            | It took at least **Slow query threshold (ms)**, 100 ms by default. Change it in **Settings → {applet.code}**; open runs are badged again without running them.     |
| **duplicate ×3**    | A query of the same shape already ran in this run, and the shape ran 3 times in all. **same values** means it also had the same values: the very same query again. |
| **N+1**             | It belongs to an N+1 group (below).                                                                                                                                |
| **update · 3 rows** | A write: what it did, and how many rows it changed, when the database said.                                                                                        |

Two queries have the **same shape** when only their values differ: {applet.code} drops comments and spacing, and replaces each value and each list of values, such as `in (1, 2, 3)`, with a placeholder. `LIMIT` and `OFFSET` stay, so the pages of `chunk()` don't count as repeats.

An **N+1 group** is three or more `SELECT`s of one shape, with different values, made by the same line of your code: typically a relation loaded inside a loop. A query with a `LIMIT` above 1 is never part of one, and neither is an insert in a loop, which shows as a duplicate. The group shows as one row, such as `N+1 · posts · ×10 · 31 ms · line 3`, named after the table it reads. Click its arrow to see its queries.

- A **time bar** beside each query is scaled to the run's slowest query.
- The filter chips **Slow**, **Duplicates**, **N+1** and **Writes** narrow the list to the queries that match any chip that's on. **In order** lists the queries as they ran; **Slowest first** sorts them by time.
- **Where a query came from** shows beside it: the line of your scratchpad, such as **line 3**, or a file of your app, such as `app/Models/User.php:42`. Click a line to go to it in the editor. Click a file to open it in your editor (see [Opening files in your editor](../guide/settings.md#opening-files-in-your-editor)); a file outside the Project or the local folder isn't opened, and its path and line are copied instead. Queries Laravel makes for itself, such as for a cache or a queue on the database, may have no place of their own.

### In the editor

Each line of the scratchpad that made queries shows how many in the gutter. A warning sign beside the count means one of them was slow or part of an N+1 group. Point at the mark to list its queries. The marks belong to the last run; editing a line removes its mark.

Plain PHP, without Laravel's database layer, makes no queries {applet.code} can see, so it has no lens.

## Run levels

The run level decides what a run may do to the database. In the scratchpad's header it's **Changes to data**: **Are kept** (Write), **Are rolled back** (Dry run) or **Aren't allowed** (Read-only). The help button beside it says what each one does and doesn't cover.

<DocsScreenshot name="code-levels" alt="The users scratchpad on shop · Production, with Changes to data set to Aren't allowed, and the help for the levels open: what the database does when changes to data are kept, rolled back or not allowed, and what isn't covered" caption="The run levels and their help, on production" light-only />

| Level         | What the database does                                                                                                | Not covered                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Read-only** | Refuses writes and schema changes. The run's transaction is rolled back.                                              | Mail, notifications, queues outside the database, HTTP calls, the cache, files and shell commands. |
| **Dry run**   | Writes happen inside transactions that are rolled back, and the [Writes tab](#dry-run-and-the-writes-tab) lists them. | The same as Read-only. The writes also hold their row locks until the run ends.                    |
| **Write**     | Writes are committed.                                                                                                 | Nothing is protected.                                                                              |

### Which level a run starts at

- **Production starts at Read-only**, and every other environment at **Write**. That's the **Code runs start read-only** switch for each environment tag in **Settings → Protected environments** (see [The safety ladder](../guide/safety.md#protected-environments)), which is on only for production out of the box.
- **A run outside a Project**, in a local folder or in no folder, starts at **Write**.
- **Plain PHP has only Write**: Read-only and Dry run need Laravel's database layer, so **Are kept** is the only answer on offer. When {applet.code} can't tell beforehand, on a server or in a container, a Read-only run or a Dry run of plain PHP stops before the code runs and says so.

The level you choose holds for that tab while it runs in the same place. Choose another environment with **Change** and the run starts at that environment's default. In a protected environment, **Are kept** is drawn in the environment's colour.

### What asks first

Each level is a kind of action on [the safety ladder](../guide/safety.md): Read-only and Dry run are **Run code**, and Write and [Apply](#apply) are **Write**. Out of the box:

| Level                      | Local, Development, Testing | Staging | Production                                               |
| -------------------------- | --------------------------- | ------- | -------------------------------------------------------- |
| **Read-only**, **Dry run** | Runs                        | Confirm | Confirm                                                  |
| **Write**                  | Runs                        | Confirm | Needs a dry run first: use Dry run, then [Apply](#apply) |
| **Apply**                  | Runs                        | Confirm | Confirm, showing how old the dry run is                  |

A Write on production doesn't start: a notice above the output says "This environment needs a dry run first." and offers **Dry run**, which switches the level and runs. Plain PHP has no dry run, so it can't write there at all.

In a protected environment, a [lint](#the-lint) finding that's marked as dangerous, such as `User::truncate()`, makes any run a **Destructive** action: out of the box, you type the environment's key, such as `production`, to confirm.

### What the levels guard

- **Read-only is enforced by the database**, on every connection the run opens: MySQL, MariaDB, PostgreSQL and SQLite each have a read-only mode. A connection to any other database can't run read-only, so the run stops there rather than go ahead unprotected.
- **A refused write** throws the app's own database exception, and a note above the output says: "The database refused a write because this run is read-only. Use Dry run to see what it would change." Its **Dry run** button runs the code again at that level.
- **The transaction stays in place.** Read-only, Dry run and Apply refuse a statement that would end their transaction, such as `COMMIT` or `BEGIN`, and on MySQL and MariaDB a statement that commits by itself, such as `CREATE TABLE` or `TRUNCATE`. They also stop the run if a connection leaves its transaction anyway. The run says which statement or connection it was.
- **Apps that keep their cache, sessions, queues or locks in the database** write to it for themselves, and a Read-only run refuses those writes too. Use Dry run.

These are guards against accidents, not a sandbox: the code runs with the app's own credentials and can still reach the database directly.

## Dry run and the Writes tab

A Dry run makes its changes inside transactions, lists them, and rolls them back. The status line then says **changes to data were rolled back**, and a **Writes** tab after **Queries** lists what the run changed: one line for each connection, table and kind of write, such as "would delete 1 row in users", with how many statements made it and on which connection. "rows unknown" means the database didn't say how many rows a statement changed.

After a Write or an Apply, the same tab says what happened: "deleted 1 row in users".

<DocsScreenshot name="code-writes" alt="A Dry run of a delete on Production: the Writes tab says Dry run, rolled back and would delete 1 row in users, 1 statement on pgsql, warns that Apply runs the code again, and offers Apply to Production…, dry run this minute" caption="The Writes tab after a dry run, with Apply" light-only />

A dry run holds the row locks of its writes until it ends, so other work on those rows waits for it. The run's [time limit](./runs.md#the-time-limit) bounds that.

## Apply

When a Dry run finishes with at least one write, its Writes tab offers **Apply to** and the environment's name, such as **Apply to Production…** (**Apply…** outside a Project). Apply runs the dry run's code again for real, and keeps the changes only if they are the same:

1. **It runs the code of the dry run**, where the dry run ran: not what's in the editor now.
2. **It asks first**, as a Write on [the safety ladder](../guide/safety.md) that the dry run previewed. On production, the confirmation shows how old the dry run is.
3. **It commits only if the writes match** the dry run's: the same connections, tables, kinds of write and numbers of rows. Then the status line says **the changes were applied**, and the Writes tab says what was written.
4. **Otherwise it rolls everything back**, the status line says **the changes weren't applied**, and the run fails with "Nothing was applied: the code made other changes than its dry run. See Writes." The Writes tab shows the dry run's writes beside the Apply's.

Mind these:

- **Side effects happen again.** Mail, jobs, HTTP calls and file changes from the dry run already happened, and Apply makes them a second time. The Writes tab warns about it.
- **Apply compares counts, not rows.** If the data changed since the dry run, `->limit(3)->update()` can change three other rows and still match. The dry run's age shows beside the button.
- **A dry run can be applied for 15 minutes.** After that the button becomes **Dry-run again**. The button shows only while the scratchpad still runs where the dry run ran.
- **Across several connections**, Apply commits them one after another. If a commit fails after another one succeeded, the run says "A commit failed partway through the Apply." and lists the connections that had committed.

## The lint

While you type, {applet.code} reads the scratchpad for code that is risky to run. A finding is underlined in the editor, and the header shows how many there are, such as **⚠ 2**, beside **Changes to data**: click it to list them with their lines.

- **Dangerous**: truncating a table, force-deleting, raw SQL or the connection's PDO, migrations and `db:wipe` or `db:seed`, schema changes, and shell commands.
- **Warnings**: committing or rolling back by hand, other Artisan commands, and side effects that no level rolls back, such as mail, jobs, events, HTTP calls, files and the cache.

The lint never stops a run. In a protected environment, a dangerous finding makes the run a Destructive action, which asks you to type the environment's key out of the box. It's advisory: it can miss dynamic calls, such as `$model->{$method}()`, and code in your app's files.

## Explain and open in {applet.database} {#explain}

Each query on the Queries tab has a **⋯** menu (an N+1 group's acts on its first query):

- **Explain in {applet.database}** opens the query in {applet.database}, ready to show its plan.
- **Open in {applet.database}** opens it in a plain query tab.
- **Copy SQL** and **Copy values** copy the query or its values.

Both open the query with its values filled in, on a {applet.database} connection to the database the run used. Neither runs anything: a plan runs only when you click **Show plan**. The two actions show for queries on MySQL, MariaDB, PostgreSQL and SQLite, while {applet.database} is there.

### Which queries can be explained

A plan needs a statement that has one, with its real values:

- **Explain shows for** `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE` and `WITH` statements, and not for others, such as `PRAGMA` or `SHOW`.
- **It's off, with the reason beside it**, when a value was cut or changed as the run captured it (a long string, binary data such as a binary UUID, text that isn't UTF-8, or an object), because the plan would be for other values. It's also off when the query uses named placeholders, such as `:id`, whose names the run doesn't keep.

{brand}'s core fills in the values as SQL literals for that connection's database and its settings, then checks that each placeholder became exactly one value. If it can't, the tab opens with the placeholders, and a message says why. Values never go into the SQL as comments.

### Which connection

The connection comes from the environment the run ran in, not the one chosen in the title bar now, and from its [links](../guide/projects.md#links):

| The environment has                                  | What happens                                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| One linked connection of the query's database engine | It's used.                                                                                             |
| Several                                              | **Choose a linked connection** lists them, those on the run's database first.                          |
| Linked connections, but none of that engine          | The connection picker, which says the query ran on another engine.                                     |
| No linked connection                                 | The connection picker, with **Link to** the Project and environment, such as **Link to shop · Local**. |
| No environment (the run was outside a Project)       | The connection picker, without **Link to**.                                                            |

<DocsScreenshot name="code-picker" alt="Choose a connection: Local has no database connection linked yet, the saved local.sqlite connection with its Local tag, Link to shop · Local ticked, Cancel and Continue" caption="The connection picker" light-only />

The **connection picker** lists your saved connections of the query's engine: those on the run's database first, then those of the environment's tag. Each one shows its environment tag. If none fits, it says so and offers **New connection…**.

**Link to …** links the connection you choose to the environment, so the next Explain or Open there needs no picker. It starts ticked only when the connection's tag is the environment's tag. Otherwise it starts unticked, with a warning such as "This connection is tagged Production, and Local is tagged Local. Link it only if it really is that environment's database.", so one **Continue** can't link a production database to a local environment by mistake. Tick it if you mean it.

{applet.database} then opens the connection, asking for a password or a host key as usual. Cancel that and nothing more happens.

### Show plan

**Explain** opens a query tab with the SQL in it, under a banner: "Opened to show this statement's plan. Nothing has run yet." The banner also says how many values weren't filled in, if any. Click **Show plan** to see the plan.

**Show plan** runs only the plan: `EXPLAIN` (`EXPLAIN QUERY PLAN` on SQLite), never `EXPLAIN ANALYZE`, which would run the statement. It goes through the connection's [safe mode](../database/safety.md) like any statement from the editor.

**Open** gives a plain query tab with the filled-in SQL and no banner. Nothing runs until you run it.

### Open failing SQL

When a run ends on an exception from a query, such as a missing table, the exception on the Result tab offers **Open failing SQL in {applet.database}**. It opens the statement with its values filled in, under the banner "This statement failed at the marked place.", with the place the database's error names marked in the editor. Edit that word and the mark goes. When the error doesn't say where, the banner says "This statement failed." Nothing runs.

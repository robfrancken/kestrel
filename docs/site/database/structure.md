<!-- verify-after-merge: WP 2.3 (Edit definition opens a query tab) -->

# Structure

See how a table is built, and change it with forms instead of writing `ALTER TABLE` by hand. Every change shows the exact SQL before it runs.

## View a table's structure

Right-click a table in the sidebar and choose **Open structure**, or pick **Structure** in the **Data / Structure** switch at the top of a table tab. The page reads like a description of the table:

- **Columns:** each column's name, its type (with **primary key**, or the column it points at, such as `bigint → customers.id`), whether it can be empty, and its default. A counter's default reads **next number**.
- **Indexes:** each index's name and columns, and whether it's unique.
- **Referenced by:** the columns in other tables that point here, in one sentence.

Checks and unique rules, triggers, the `CREATE` statement and details such as owner, storage engine, collation and size fold under **More**. The **···** menu has **Copy CREATE TABLE** and **Show in the ER diagram**.

Views and materialized views show their columns, with the definition and details under **More**, read-only.

<DocsScreenshot name="structure-overview" alt="The structure of customers on prod-eu: its columns with their types, whether they can be empty and their defaults, then its indexes and the tables that point to it" caption="A table's structure" />

## Change a table

Click **Change the structure…** to edit the table. The editor has a tab for each part: **Columns**, **Indexes**, **Foreign keys**, **Constraints**, **Triggers**, **DDL** and **Info**. Each change is staged and marked **Added**, **Changed** or **Dropped**, and nothing happens in the database until you apply it.

- **Columns:** add with **Add column**, rename, change the type, NULL, default, comment or collation, and drop. On MySQL and MariaDB you can also choose where a new column goes, by dragging it or with its arrows.
- **Indexes, foreign keys, checks and unique constraints:** add and drop. To change one, drop it and add it again.
- **Primary key:** set or remove it with the key toggle on each column.
- **Table:** change the comment on the **Info** tab, or rename the table from the sidebar.

The type picker lists the database's built-in types and your own types, such as enums, with fields for length, precision and scale where they apply. A default is **No default**, **NULL**, a **Value** or an **Expression**.

The **Pending changes** list at the bottom shows everything you've staged. Undo a single change there, or click **Undo changes** at the top, which asks first and can't be undone. With nothing staged, **Done** goes back to the overview.

<DocsScreenshot name="structure" alt="The structure of customers on prod-eu, Columns tab: phone renamed to mobile and marked Changed, preferences marked Dropped, a new column nickname of type text marked Added, Undo changes and Review 3 changes in the header, and three pending changes listed at the bottom" caption="The structure tab" />

### Review and apply

Click **Review 3 changes** (the number is how many you've staged). **Review changes to customers** shows the statements that will run, exactly as shown, with warnings such as "Dropping column "preferences" deletes its data":

- If the database can change structure inside a transaction (PostgreSQL and SQLite), everything runs in one transaction: if a statement fails, nothing is applied.
- Otherwise (MySQL and MariaDB), the statements run one at a time. If one fails, the ones before it stay applied, {brand} says how many ("Applied 2 of 5 statements before this error"), and reloads the structure so you can see where things stand.

Click **Apply 3 statements** to run them. On a production connection, the review says so, and you type the connection's name to confirm. See [Safe mode](./safety.md).

<DocsScreenshot name="structure-review" alt="Review changes to customers: DROP COLUMN preferences, RENAME COLUMN phone TO mobile and ADD COLUMN nickname text, a warning that dropping preferences deletes its data, Runs in one transaction, a note that you'll type prod-eu to confirm, Cancel and Apply 3 statements" caption="Review changes" light-only />

If someone else changes the table while you have changes waiting, {brand} tells you, so you can review your changes against the new structure or discard them all to reload it.

### SQLite tables

SQLite's `ALTER TABLE` can't make every change, for example changing a column's type or dropping a constraint. For those, {brand} follows SQLite's documented procedure: it copies the table into a new one and recreates its indexes and triggers. The review warns you when a change needs this rebuild.

## Create a table

Choose **Create table…** from a schema's or database's right-click menu, or from the command palette. The same editor opens for an empty table: fill in **Table name**, add columns, keys and indexes, then click **Review CREATE TABLE**. Some databases offer table options, such as the storage engine and character set on MySQL, or `STRICT` and `WITHOUT ROWID` on SQLite. Once it's applied, the tab shows the new table's structure.

## Other objects

Right-click an object in the sidebar for:

- **Rename…**
- **Truncate…** deletes every row of a table. On PostgreSQL you can also restart its sequences (**Restart identity**) and truncate the tables that reference it (**Cascade**).
- **Drop…** removes the object. Where the database supports it, **Cascade** also drops the objects that depend on it.
- **Create schema…** and **Create database…**, on a database.

Each of these dialogs names the object, the connection and its environment, such as "Drop table store_hours on prod-eu (production)?", and shows the statement it will run, so you always know where the change will happen.

## Views, functions, procedures and triggers

Choose **Edit definition in a query tab** to open a view's, function's, procedure's or trigger's definition in a new query tab, ready to run: usually as `CREATE OR REPLACE`, or with a `DROP … IF EXISTS` before the `CREATE`. Change it there and run it like any other SQL. A table's **Triggers** tab has **Edit definition in a query tab** for each trigger too.

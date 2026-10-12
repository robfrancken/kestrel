<!-- verify-after-merge: WP 2.3 (Edit definition opens a query tab) -->

# Structure

See how a table is built, and change it with forms instead of writing `ALTER TABLE` by hand. Every change shows the exact SQL before it runs.

## View a table's structure

Right-click a table in the sidebar and choose **Open structure**, or click **Structure** in a table tab's toolbar. The structure tab has these sections:

- **Columns:** name, type, whether it can be NULL, default, auto increment, comment and collation. Generated and identity columns are marked.
- **Indexes:** columns, whether it's unique, method and condition.
- **Foreign keys:** the columns, the table and columns they reference, and what happens on update and delete. **Referenced by** lists the foreign keys in other tables that point here.
- **Constraints:** check constraints and unique constraints.
- **Triggers:** timing, events and definition.
- **Info:** the table's comment and details such as owner, storage engine, collation, size and estimated rows, depending on the database.
- **DDL:** the `CREATE` statement for the table.

## Change a table

Edit the table in place. Each change is staged and marked as added, changed or dropped, and nothing happens in the database until you apply it.

- **Columns:** add, rename, change the type, NULL, default, comment or collation, and drop. On MySQL and MariaDB you can also move a column.
- **Indexes, foreign keys, checks and unique constraints:** add and drop.
- **Primary key:** set or remove it with the key toggle on each column.
- **Table:** change the comment, or rename the table from the sidebar.

The type picker lists the database's built-in types and your own types, such as enums, with fields for length, precision and scale where they apply.

The **Pending changes** list shows everything you've staged. Undo a single change there, or click **Discard all**.

### Review and apply

Click **Review changes**. The review shows the statements that will run, exactly as shown:

- If the database can change structure inside a transaction (PostgreSQL and SQLite), everything runs in one transaction: if a statement fails, nothing is applied.
- Otherwise (MySQL and MariaDB), the statements run one at a time. If one fails, the ones before it stay applied, and {brand} reloads the structure so you can see where things stand.

On a production connection you type the connection's name to confirm. See [Safety](./safety.md).

If someone else changes the table while you have changes waiting, {brand} tells you, so you can review your changes against the new structure or discard them.

### SQLite tables

SQLite's `ALTER TABLE` can't make every change, for example changing a column's type or dropping a constraint. For those, {brand} follows SQLite's documented procedure: it copies the table into a new one and recreates its indexes and triggers. The review warns you when a change needs this rebuild.

## Create a table

Choose **Create table…** from a schema's or database's right-click menu. The same editor opens for an empty table: name it, add columns, keys and indexes, then click **Review CREATE TABLE**. Some databases offer table options, such as the storage engine and character set on MySQL, or `STRICT` and `WITHOUT ROWID` on SQLite.

## Other objects

Right-click an object in the sidebar for:

- **Rename…**
- **Truncate…** deletes every row of a table. On PostgreSQL you can also restart its sequences and truncate the tables that reference it.
- **Drop…** removes the object. Where the database supports it, **Cascade** also drops the objects that depend on it.
- **Create schema…** and **Create database…**

Each of these dialogs names the object, the connection and its environment, so you always know where the change will happen.

## Views, functions, procedures and triggers

Choose **Edit definition** to open a view's, function's, procedure's or trigger's definition in a new query tab. Change it there and run it like any other SQL.

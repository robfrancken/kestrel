# Schema diff

A schema diff compares two schemas, such as your local database and staging, lists what is different, and writes the script that makes the target match the source. Use it to check that a migration did what you meant, or to bring a database you set up by hand in line.

## Compare two schemas

Open a comparison in one of these ways:

- Right-click a schema, or a database on MySQL, MariaDB or SQLite, and choose **Compare with…**. It becomes the source.
- Right-click a connection and choose **Compare schemas…**. It becomes the target.
- Choose **New schema comparison…** in the command palette.

The **Schema diff** tab opens on the target connection, titled "_source_ compared with _target_". Pick the **Source** and the **Target**, then press **Compare**, or <kbd>⌘↩</kbd> / <kbd>Ctrl+Enter</kbd>. **Options** can ignore whitespace, column order, comments, owners and tablespaces, and choose which kinds of object to compare. Grants aren't compared yet.

<DocsScreenshot name="schema-diff" alt="A Schema diff tab comparing prod-eu's analytics schema with public: 9 differences, 3 destructive: audit_log added, orders changed, a removed table and an enum change marked Destructive and left unticked, the order_totals view changed, the definitions of audit_log, and the SQL script for the ticked changes" caption="A schema diff" light-only />

Both sides must be the same kind of database: PostgreSQL with PostgreSQL, MySQL or MariaDB with either, SQLite with SQLite.

## Choose the changes

**Differences** says what the script would do to the target, in words: **New table: gift_cards**, **Changed column: status**, **Dropped index: orders_legacy_idx**, each after a dot coloured by risk (green for new, amber for changed, red for dropped). The line under the title counts them. Tick the ones you want, or use **Select all** and **Select none**. A change that loses data, such as dropping a column, is marked **Destructive** and starts unticked. **Definitions** shows the object on each side.

## Use the script

The **Script** shows the statements for what you ticked, as **SQL** or as a **Laravel migration**. **Open the script** opens it in a query tab on the target, where the target's safe mode asks before anything runs. You can also **Copy** it or **Save as file…**.

**Run changes on** _target_**…** runs the SQL straight away. It shows the statements to review, then runs them through the target's [safe mode](./safety.md); on production you type the connection's name. Where the database can't change its structure in one transaction, such as MySQL, the review says so: each statement stays applied even if a later one fails.

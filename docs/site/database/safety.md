# Safe mode

{applet.database} is built to be safe with production databases. Every connection has an environment and a safe mode level, and {brand} checks every statement against that level before it runs, wherever it comes from: the SQL editor, edits in the data grid, structure changes, imports, SQL files and backup restores.

Safe mode is how {applet.database} takes part in {brand}'s [safety ladder](../guide/safety.md), which covers every applet: environments and their tags, protected environments, the rules a team commits in its project file, and the Project timeline.

## Environments

Each connection has an environment: **local**, **development**, **testing**, **staging** or **production**. You set it in the [connection form](./connections.md#the-connection-form), next to its colour. The environment decides:

- the connection's default safe mode level (below);
- how the window marks the connection, so you always know where you are.

## Safe mode levels

| Level                              | What it does                                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| **Off**                            | Everything runs without asking.                                                    |
| **Confirm destructive statements** | Asks before statements that drop, truncate or change every row.                    |
| **Confirm writes**                 | Asks before anything that changes data or structure.                               |
| **Confirm every statement**        | Asks before every statement you run from the editor or a SQL file.                 |
| **Read-only**                      | Only reads run. Changes are refused, and the database session itself is read-only. |

Browsing tables and the object tree never asks: {brand} only reads there.

### The default for each environment

A new connection uses **Use environment default**. Out of the box the defaults are:

| Environment | Default level                  |
| ----------- | ------------------------------ |
| Local       | Confirm destructive statements |
| Development | Confirm destructive statements |
| Testing     | Confirm destructive statements |
| Staging     | Confirm writes                 |
| Production  | Confirm writes                 |

Change them in **Settings → Safety → Default safe mode per environment** (see [Settings](../guide/settings.md#safety)). Connections on the environment default pick up the change at once. Lowering the production default asks you first, and turning it off asks you to type `production`.

### Changing a connection's level

- In the connection form, set **Safe mode** to a level or to **Use environment default**.
- While connected, click the safe mode item in the status bar, next to the environment badge, and pick a level, or **Environment default** to go back to the environment's. The menu, **Safe mode for** and the connection's name, saves the level with the connection, so it applies every time it opens; the Project environment doesn't change it. Or run **Change safe mode level** from the command palette.

<DocsScreenshot name="safe-mode-menu" alt="The status bar of a production connection with the Safe mode for menu open: Environment default, the five levels, and How safe mode works" caption="The status bar: Safe mode" />

**How safe mode works**, at the bottom of the menu or behind the **?** beside the item, explains each level.

Lowering the level of a production connection asks you first. Turning safe mode off on production asks you to type the connection's name.

## What counts as destructive

{brand} reads each statement and sorts it into a kind: **READ**, **WRITE**, **DDL** (structure), **TRANSACTION**, **SESSION** or **UNKNOWN**. A statement is destructive when:

- an `UPDATE` or `DELETE` has no `WHERE` clause, or one that is always true (`WHERE 1 = 1`, `WHERE 2 > 1`, `WHERE -1`), so it affects every row;
- it deletes every row in a table;
- it drops an object, and everything in it;
- it truncates a table;
- it removes a column or constraint, and its data;
- it replaces rows: on SQLite, MySQL and MariaDB, `REPLACE`, `INSERT OR REPLACE` and `UPDATE OR REPLACE` delete the rows a new row conflicts with, and what cascades from them;
- it creates a trigger whose body does any of these, which then runs on every write the trigger fires on;
- it turns on SQLite's `writable_schema`, which lets a statement corrupt the database file;
- it turns off read-only mode for the session.

A statement {brand} doesn't recognise is treated as a write, to be safe.

## The confirmation dialog

When a statement needs your OK, {brand} shows a dialog before anything runs.

<DocsScreenshot name="safety-confirm" alt="The confirmation dialog on prod-eu (production): an UPDATE, and a DELETE without a WHERE clause marked destructive, with a box to type the connection name before Run 2 statements is enabled" caption="The confirmation dialog" light-only />

- The heading names the connection and its environment, such as "Run 3 statements on prod-eu (production)?". For grid edits it reads "Save changes to …", for structure changes "Apply structure changes to …", and so on.
- It lists every statement exactly as it will run, with its kind, and marks destructive ones with the reason in plain words.
- The button says what will happen: **Run 3 statements**, **Save changes**, **Apply changes**, **Import**, **Run file** or **Restore**.
- **Cancel** has the focus, so pressing Enter by accident doesn't run anything.

What you review is exactly what runs: {brand} runs the statements you saw, byte for byte, or nothing.

### Typing the connection name on production

On a production connection, when at least one statement can't be undone, the dialog also asks you to type the connection's name, as in the picture above. The confirm button stays disabled, and Enter does nothing, until the name matches exactly.

You can turn this off in **Settings → Safety** with **Type the connection name on production**. We recommend leaving it on.

## Read-only connections

With **Read-only**, {brand} refuses anything that isn't a read before it reaches the database. It also opens the database session read-only where the engine supports it, as a second line of defence:

- PostgreSQL: every transaction is read-only.
- MySQL and MariaDB: every transaction is read-only. These engines still allow some structure changes in a read-only transaction, so {brand}'s own check is what stops them.
- SQLite: the file is opened read-only.

Editing in the data grid is turned off, and so are **Rename…**, **Truncate…**, **Drop…** and **Import CSV…** in the object tree's menu. The status bar reads **Read-only**, and the window title ends in "(read-only)".

## Statements that are never run

On a SQLite connection, {brand} refuses `ATTACH` and `VACUUM INTO` at every safe mode level, **Off** included, wherever the SQL comes from: the SQL editor, **Run SQL file**, or a plan opened from another applet. Both open or write a file by name, outside the database file you chose. To work with another database file, open it as its own connection; to copy one, [back it up](import-export-backup.md). `DETACH` and plain `VACUUM` run as usual.

## Knowing where you are

{brand} makes the connection you're working on hard to miss:

- **The environment badge** in the status bar shows the environment. On staging and production it is outlined in the environment's colour, with a ringed dot; on production it is always red and reads **PRODUCTION**. On the other environments its dot takes the connection's colour, if you picked one.
- **The title bar.** On staging and production the whole title bar takes the environment's colour while {applet.database} is on screen. Production is always red; a staging connection's own colour, if you picked one, takes the environment's place.
- **The window title** names the connection, then "— production" on a production connection and "(read-only)" when safe mode is read-only.

## Every change shows its SQL first

Edits in the data grid, structure changes and imports all show the exact SQL they will run before you commit. That review counts as the confirmation, so you aren't asked twice.

## Team floors and SQL

A team can commit a minimum rung for each environment of a Project in its project file (see [the safety ladder](../guide/safety.md)). For a connection linked to a Project environment with a floor, a statement that writes needs at least the floor's **write** rung, and a destructive one at least its **destructive** rung (and never less than its write rung):

- **Confirm** or **Preview first** ask for a confirmation: the confirmation shows the exact statements, so it is the preview.
- **Type the name** asks you to type the connection's name.
- **Block** refuses the statement.

The dialog says which Project environment asked for it. What applies is the stricter of the floor and the connection's safe mode: a floor can make {brand} ask more, never less. Without a floor, safe mode works exactly as described above.

Confirmations you approve or cancel on a Project's protected environments, and structure changes applied to a linked connection, are recorded in the Project's timeline (see [the safety ladder](../guide/safety.md)).

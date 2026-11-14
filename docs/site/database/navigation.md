# Navigation

Once a connection is open, {applet.database}'s window has the object tree on the left and your tabs in the middle. This page covers finding your way around a database: the object tree, object menus, Show DDL and Open Anything.

The rest of the window, such as the title bar, the status bar, the panels and notifications, is described in [The window](../guide/window.md), and the command palette in [Command palette and keyboard](../guide/command-palette.md). Your query history, saved queries and the console log are in [History and saved queries](./history.md). To see everything at once, your Projects, databases and servers, go to [Home](../guide/home.md) with <kbd>⌥⌘0</kbd> / <kbd>Ctrl+Alt+0</kbd>.

## The object tree

The sidebar's **Objects** panel shows what's in the database. At the top are the connection's name, its environment in words after a coloured dot, the engine and server version, and where it points.

<DocsScreenshot name="explorer" alt="The Objects panel for prod-eu: the connection's header, the database switcher, Find a table, and the public schema with its tables folded and its views, materialized views, functions, procedures, triggers, sequences and types listed" caption="The object tree" />

Objects are grouped by kind: **Tables** (with their **Partitions** under them), **Views**, **Materialized views**, **Foreign tables**, **Functions**, **Procedures**, **Triggers**, **Sequences** and **Types**, depending on what the engine has. Each group shows how many objects it holds. On PostgreSQL, the tree starts with your schemas; on MySQL and MariaDB, with your databases. With only one, as in SQLite, there's nothing to nest: each group is a small heading such as **Tables · 27**, with its objects in a flat list under it, and clicking the heading folds it.

The tree loads each level only when you open it, so it stays quick with tens of thousands of tables.

- **Open an object:** double-click it or press <kbd>Enter</kbd>. A table or view opens its data in the [data grid](./data-grid.md); functions, procedures, triggers, sequences and types open their definition.
- **With the keyboard:** the arrow keys move and expand, <kbd>Home</kbd> and <kbd>End</kbd> jump to the ends, and typing a name's first letters jumps to it.
- **Select several objects:** <kbd>⌘</kbd>-click / <kbd>Ctrl</kbd>-click adds one, and <kbd>Shift</kbd>-click or <kbd>Shift</kbd> with the arrow keys selects a range. The menu then offers what works on all of them, such as **Export selected tables…**.
- **Show or hide the sidebar:** <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd>.

### Filter the tree

Type in **Find a table** above the tree. It narrows the tree to names that contain what you typed, and highlights the match. In very large schemas, {brand} also searches the database for objects you haven't opened yet.

### Choose which schemas to show

On engines with schemas, such as PostgreSQL, click **Choose visible schemas** (the filter button beside the database name) to pick the schemas the tree shows. System schemas stay hidden until you choose them. {brand} remembers the choice for each database.

### Switch database

Press <kbd>⇧⌘O</kbd> / <kbd>Ctrl+Shift+O</kbd>, or click the database name at the top of the tree, then type to **Find a database…** and press <kbd>Enter</kbd>. The tree reloads, and new query tabs start in that database. Tabs you already have keep their own database.

## Object menus

Right-click an object, or select it and press <kbd>Shift+F10</kbd>, for its menu.

<DocsScreenshot name="explorer-menu" alt="The tree filtered to ord, with the menu of the orders table open: Open data, New query, Open structure, Show DDL, Export, Import CSV, Rename, Truncate, Drop, the copy items, Refresh objects and Reveal in tree" caption="The object tree: a table's menu" light-only />

The tree's own items are:

| Item                    | What it does                                                              |
| ----------------------- | ------------------------------------------------------------------------- |
| **Show DDL**            | Opens the object's definition (its `CREATE` statement) in a read-only tab |
| **Copy name**           | Copies the bare name, such as `orders`                                    |
| **Copy qualified name** | Copies the name with its schema, such as `public.orders`                  |
| **Copy quoted name**    | Copies the name quoted for the engine, such as `"public"."orders"`        |
| **Refresh objects**     | Reloads that part of the tree                                             |
| **Reveal in tree**      | Opens the tree down to the object and selects it                          |

The menu also has the actions of the rest of {applet.database} that apply to the object: **Open data** ([Data grid and editing](./data-grid.md)), **New query** and **Open in new query tab** ([SQL editor](./sql-editor.md)), **Open structure**, **Rename…**, **Truncate…** and **Drop…** ([Structure](./structure.md)), and **Export…** and **Import CSV…** ([Import, export and backup](./import-export-backup.md)). A schema or database has its own, such as **Create table…**.

### Show DDL

**Show DDL** works for tables, partitions, views, materialized views, foreign tables, functions, procedures, triggers, sequences and types. The definition opens in a read-only tab named after the object, with **Copy DDL**, **Open DDL in a new query tab** to edit the definition as SQL, and **Reload DDL**.

<DocsScreenshot name="show-ddl" alt="A DDL tab for the orders table: its CREATE TABLE statement, an index and a foreign key, with Copy DDL, Open DDL in a new query tab and Reload DDL above it" caption="The DDL tab" light-only />

## Open Anything

Press <kbd>⌘P</kbd> / <kbd>Ctrl+P</kbd> to find anything by name: tables, views, routines and other objects, saved queries, and connections. Matching is fuzzy, so `ordit` finds `order_items`. The connection you're searching shows at the top right.

<DocsScreenshot name="open-anything" alt="Open Anything with ord typed: matching tables, a function, a type and a trigger under Objects, and a saved query under Saved queries" caption="Open anything" light-only />

Results come in groups: **Recent**, **Objects**, **Saved queries** and **Connections**. With nothing typed, it shows what you opened recently on this connection.

- <kbd>Enter</kbd> opens the item: a table's data, a routine's definition, a saved query in a new tab, or a connection in this window.
- <kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd> opens a table in a new tab, or a connection in a new window.
- Typing `>` switches to the [command palette](../guide/command-palette.md).

Opening a connection from here asks for its password or host key the same way the start page does (see [Known hosts](./connections.md#known-hosts)).

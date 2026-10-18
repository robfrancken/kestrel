<!-- verify-after-merge: WP 2.3 (SQL editor shortcuts) -->

# Navigation

Once a connection is open, the window has the object tree on the left, your tabs in the middle, and panels on the right and at the bottom. This page explains how to find things: the object tree, Open Anything, the command palette, and the panels for history, saved queries and the console log. To see everything at once, your Projects, databases and servers, go to [Home](./home.md) with <kbd>⌥⌘0</kbd> / <kbd>Ctrl+Alt+0</kbd>.

## The object tree

The sidebar's **Objects** panel shows what's in the database. At the top are the connection's name, its environment badge and the server version.

<DocsScreenshot name="explorer" alt="The object tree with tables, views and functions grouped by kind" />

Objects are grouped by kind: **Tables** (with their **Partitions** under them), **Views**, **Materialized views**, **Functions**, **Procedures**, **Triggers**, **Sequences** and **Types**, depending on what the engine has. Each group shows how many objects it holds. On PostgreSQL, the tree starts with your schemas; on MySQL and MariaDB, with your databases.

The tree loads each level only when you open it, so it stays quick with tens of thousands of tables.

- **Open an object:** double-click it or press <kbd>Enter</kbd>. A table or view opens its data; functions, procedures, triggers, sequences and types open their definition.
- **With the keyboard:** the arrow keys move and expand, <kbd>Home</kbd> and <kbd>End</kbd> jump to the ends, and typing a name's first letters jumps to it.
- **Show or hide the sidebar:** <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd>.

### Filter the tree

Type in **Filter objects** above the tree. It narrows the tree to names that contain what you typed, and highlights the match. In very large schemas, {brand} also searches the database for objects you haven't opened yet.

### Choose which schemas to show

On engines with schemas, such as PostgreSQL, click **Choose visible schemas** to pick the schemas the tree shows. System schemas stay hidden until you choose them. {brand} remembers the choice for each database.

### Switch database

Press <kbd>⇧⌘O</kbd> / <kbd>Ctrl+Shift+O</kbd>, or click the database name at the top of the tree, then type to **Find a database…** and press <kbd>Enter</kbd>. The tree reloads, and new query tabs start in that database. Tabs you already have keep their own database.

## Object menus

Right-click an object, or select it and press <kbd>Shift+F10</kbd>, for its menu:

| Item                    | What it does                                                              |
| ----------------------- | ------------------------------------------------------------------------- |
| **Show DDL**            | Opens the object's definition (its `CREATE` statement) in a read-only tab |
| **Copy name**           | Copies the bare name, such as `orders`                                    |
| **Copy qualified name** | Copies the name with its schema, such as `public.orders`                  |
| **Copy quoted name**    | Copies the name quoted for the engine, such as `"public"."orders"`        |
| **Refresh objects**     | Reloads that part of the tree                                             |
| **Reveal in tree**      | Opens the tree down to the object and selects it                          |

The menu also offers actions from other parts of {brand}, such as opening a table's data or structure, when they apply to the object.

### Show DDL

**Show DDL** works for tables, views, materialized views, functions, procedures, triggers and sequences. The DDL tab has **Copy**, **Refresh**, and **Open in new query tab** to edit the definition as SQL.

## Open Anything

Press <kbd>⌘P</kbd> / <kbd>Ctrl+P</kbd> to find anything by name: tables, views, routines and other objects, saved queries, and connections. Matching is fuzzy, so `ordit` finds `order_items`.

<DocsScreenshot name="open-anything" alt="Open Anything listing matching tables, saved queries and connections" />

Results come in groups: **Recent**, **Objects**, **Saved queries** and **Connections**. With nothing typed, it shows what you opened recently on this connection.

- <kbd>Enter</kbd> opens the item: a table's data, a routine's definition, a saved query in a new tab, or a connection in this window.
- <kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd> opens a table in a new tab, or a connection in a new window.
- Typing `>` switches to the command palette.

## The command palette

Every action in {brand} is a command, and the command palette lists them all. Press <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>, or click **Search or run a command** at the top of the window, type part of a command's name and press <kbd>Enter</kbd>. Each command shows its shortcut, if it has one.

The [keyboard shortcuts](../shortcuts.md) page lists every default shortcut. You can change them in **Settings → Keyboard shortcuts** (see [Settings](./settings.md)).

### Verbs

When the window has a Project, the palette shows the Project and environment at the top and lists **verbs** first: short words that act on that environment. Type `connect` to open the environment's database connection, `open users` to find `users` in it (opening that connection first if the window shows another), or `timeline` to see the Project's timeline. When the environment has several connections, or none yet, they take you to the Project overview to choose or link one. When a verb needs something the environment doesn't have yet, such as a linked connection, the palette offers **Link a connection to shop · Staging…** instead, which opens the Project overview there.

## Links

Many actions that hand work from one part of {brand} to another can be shared as a link: **Copy link** next to a hand-off in the Project overview puts it on the clipboard. A link names the Project by the `name` in its project file and the environment by its key, and carries what the action needs, such as a query. It never carries a password, a token or a connection's address: whoever opens it uses their own connections.

Opening a link (from a chat, a ticket, or your system's notifications) always shows a confirmation first: **Open in {applet.database} · shop · Staging: a query tab with this SQL?**, with what the link carries as plain text. Nothing opens until you press **Open**, and what opens never runs on its own: you check it, then press its own button. {brand} refuses links to anything that can't be opened from a link, and says why. If you have several Projects with that name, or the environment has several connections that fit, it asks which one; if it has none, it says so and offers to link one.

## Notifications

When a long job such as a backup or a restore finishes, {brand} lists it under the bell in the status bar, with the number you haven't seen. Click one to mark it read, and to open what it's about when it points at something; **Mark all read** clears the count. Run **Show notifications** from the command palette to see them anywhere. While no {brand} window is focused, your operating system shows the notification too (turn that off in **Settings → General → System notifications**). Notifications never contain passwords.

## Panels

Besides the sidebar, there's a right panel and a bottom panel:

| Panel        | Toggle                                 |
| ------------ | -------------------------------------- |
| Sidebar      | <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd>      |
| Right panel  | <kbd>⌥⌘B</kbd> / <kbd>Ctrl+Alt+B</kbd> |
| Bottom panel | <kbd>⌘J</kbd> / <kbd>Ctrl+J</kbd>      |

## History, saved queries and the console log

### Query history

Every statement you run is recorded. Press <kbd>⇧⌘H</kbd> / <kbd>Ctrl+Shift+H</kbd>, or choose **View → Show query history**, to open the **History** panel.

<DocsScreenshot name="history" alt="The History panel with a search box, filters and past statements" />

- **Search history…** finds statements by their text.
- Filter by **Connection**, **Status** (**Succeeded**, **Failed** or **Cancelled**) and **Date** (**Any time**, **Today**, **Last 7 days** or **Last 30 days**).
- Each entry shows the connection, when it ran, how long it took and how many rows it returned or changed.
- An entry's actions: **Open in new query tab**, **Insert at cursor**, **Copy SQL** and **Delete from history**.
- **Clear this connection's history** or **Clear all history** deletes entries for good, after asking.

New statements appear in the list while the panel is open. How long history is kept is set in **Settings → History**.

### Saved queries

Queries you want to keep live in the **Saved queries** panel: choose **View → Show saved queries**. You save a query from a query tab; see the [SQL editor](./sql-editor.md).

When you save one, you give it a **Name**, a **Folder**, and choose where it's **Available in**: **All connections**, or **This connection only**.

In the panel you can:

- search by name or SQL with **Search saved queries…**;
- open a query in a new tab with **Open in new query tab**, or by pressing <kbd>Enter</kbd>;
- organise queries in folders: **New folder**, **Rename**, **Move to folder** and **Delete**, or drag queries and folders where you want them;
- press <kbd>F2</kbd> to rename and <kbd>Delete</kbd> to delete.

Deleting a folder keeps its queries: they move to the folder above. Saved queries also show up in [Open Anything](#open-anything).

### The console log

The **Console log** panel lists every statement {brand} sends to the database for this connection: what you run in the editor, the SQL behind grid edits and structure changes, imports, and the queries {brand} runs itself to load the object tree. Press <kbd>⇧⌘L</kbd> / <kbd>Ctrl+Shift+L</kbd> to show or hide it.

Each row shows the time, where the statement came from, its status, how long it took, the rows, the SQL and any error. You can:

- filter by **Origin** (**Editor**, **Grid**, **Structure**, **Import**, **SQL file**, **Restore** or **App**) and **Status**;
- **Copy SQL** from any row;
- **Clear console** for this connection.

The console keeps the last 5,000 statements in each window, and isn't saved when you close {brand}.

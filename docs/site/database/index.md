# {applet.database}

{applet.database} ({applet.database.descriptor}) is the {brand} applet for PostgreSQL, CockroachDB, MySQL, MariaDB, SQLite, libSQL / Turso, DuckDB and ClickHouse, with Amazon Redshift in preview. Connect through SSH tunnels, browse and edit tables in a fast grid, write and run SQL, change structure, move data in and out, and stay safe on production. Every feature is free.

Open it from the bar on the left of the window, or with <kbd>⌥⌘1</kbd> / <kbd>Ctrl+Alt+1</kbd>. It opens on the start page, with your saved connections. [Getting started](../getting-started.md) walks you through your first connection.

## Connections

- [The start page](./connections.md#the-start-page): your saved connections, each Project's first, then the rest in your groups, with search.
- [Your first connection](./connections.md#your-first-connection): pick an engine, or paste a connection URL to fill in the form.
- [Organise your connections](./connections.md#organise-your-connections) in groups, by dragging, and from the keyboard.
- [The connection form](./connections.md#the-connection-form): the engine, the address, the environment, the safe mode level and a colour.
- [Passwords](./connections.md#passwords-and-other-secrets) are kept in your system's secret storage, or asked for every time.
- [TLS](./connections.md#tls), from **Prefer** to verifying the certificate and host name, with client certificates.
- [SSH tunnels](./connections.md#ssh-tunnels) through up to five hops, with your `~/.ssh/config` aliases, and [known hosts](./connections.md#known-hosts) checked every time.
- [Startup SQL](./connections.md#startup-sql): session settings that run on every new session.
- [A pre-connect command](./connections.md#pre-connect-command) that fetches short-lived credentials, such as a cloud database token, each time you connect.
- [Test a connection](./connections.md#test-a-connection) step by step, from each SSH hop to the login.
- [Open a connection](./connections.md#open-a-connection) in this window or a new one, or [quick connect](./connections.md#quick-connect) to a URL or a SQLite file, also [from the command line](./connections.md#from-the-command-line).
- [Export and import connection files](./connections.md#export-and-import-connection-files), and [import connections from other apps](./connections.md#from-other-apps).

## Finding your way

- [The object tree](./navigation.md#the-object-tree): schemas or databases, and every kind of object in them, loaded as you open them, with [a filter](./navigation.md#filter-the-tree) and [visible schemas](./navigation.md#choose-which-schemas-to-show).
- [Switch database](./navigation.md#switch-database) with <kbd>⇧⌘O</kbd> / <kbd>Ctrl+Shift+O</kbd>.
- [Object menus](./navigation.md#object-menus): everything you can do with a table, view or routine, from one right-click.
- [Show DDL](./navigation.md#show-ddl): an object's `CREATE` statement, read-only, to copy or open as a query.
- [Open Anything](./navigation.md#open-anything): find any table, routine, saved query or connection by name with <kbd>⌘P</kbd> / <kbd>Ctrl+P</kbd>.

## The data grid

- [Open a table](./data-grid.md#open-a-table) and page through it, however big, with [row counts](./data-grid.md#pages-and-row-counts).
- [Sort](./data-grid.md#sort), [filter](./data-grid.md#filter) with nested conditions, and [arrange the columns](./data-grid.md#columns).
- [Edit data](./data-grid.md#edit-data): edits are staged, and you [review the exact SQL and commit](./data-grid.md#review-and-commit) in one transaction.
- [Edit several rows](./data-grid.md#edit-several-rows) at once, and [paste rows](./data-grid.md#paste-as-new-rows) from a spreadsheet as new rows.
- [Foreign keys](./data-grid.md#foreign-keys): follow one to the row it points to, [pick a value](./data-grid.md#pick-a-value) from the referenced table, and see the [rows that reference a row](./data-grid.md#rows-that-reference-a-row).
- [Row details](./data-grid.md#row-details): a row as a form, one field per column.
- [Copy](./data-grid.md#copy) cells as text, CSV, JSON, Markdown or `INSERT` statements.

## The SQL editor

- [Query tabs](./sql-editor.md#query-tabs), each with its own session, [database and schema, and transaction state](./sql-editor.md#database-schema-and-transactions).
- [Writing SQL](./sql-editor.md#writing-sql) with highlighting and completion from your schema, and [Vim mode](./sql-editor.md#vim-mode) if you like.
- [Run queries](./sql-editor.md#run-queries): the statement at the cursor or the whole tab, with [results](./sql-editor.md#results) that stream in, a tab for each statement, and [errors](./sql-editor.md#errors) marked where they are.
- [Query parameters](./query-parameters.md): placeholders such as `:id`, with their values asked for and sent apart from the SQL.
- [Query plans](./query-plans.md): how the database runs a statement, as a tree or a flame graph, with the likely problems marked.
- [Charts](./charts.md) of a result: bar, line, area, scatter or pie.
- [Snippets](./snippets.md): SQL you use often, inserted by a short prefix.
- [Split panes](../guide/window.md#split-panes): up to four panes of tabs side by side.

## SQL files

- [SQL files](./sql-files.md): open and save `.sql` files on disk in a query tab, with recent files, changes made in another editor, and unsaved changes kept when you quit.

## History and saved queries

- [History and saved queries](./history.md): every statement you've run, queries you keep in folders, and the console log of every statement {brand} sends.

## Structure

- [View a table's structure](./structure.md#view-a-table-s-structure): its columns, keys, indexes and more.
- [Change a table](./structure.md#change-a-table) in place, then [review the DDL and apply it](./structure.md#review-and-apply).
- [Create a table](./structure.md#create-a-table), and work with [other objects](./structure.md#other-objects): rename, truncate, drop, and edit the definition of views and routines.
- [ER diagrams](./er-diagrams.md): a schema's tables and foreign keys, drawn for you, to export as an image or Mermaid.
- [Schema diff](./schema-diff.md): compare two schemas, and get the SQL or a Laravel migration that makes one match the other.

## The server

- [Server activity](./server-activity.md): sessions, blocking queries, locks and the server's status, and stopping a query.
- [Users and privileges](./users.md): accounts and roles, and what they may do, changed after you review the SQL.

## Import, export and backup

- [Export data](./import-export-backup.md#export-data) from a table, a query or several tables as CSV, TSV, JSON or SQL.
- [Import a CSV file](./import-export-backup.md#import-a-csv-file) into a table, new or existing.
- [Run a SQL file](./import-export-backup.md#run-a-sql-file) of any size.
- [Back up and restore](./import-export-backup.md#back-up-and-restore) with each engine's own tools.
- [Jobs](./import-export-backup.md#jobs): imports, exports, backups and restores run in the background.

## Snapshots and masked clones

- [Snapshots](./snapshots.md): what a snapshot keeps, where, for how long, and what a [restore](./snapshots.md#restore) replaces.
- [The step diff](./snapshots.md#step-diff): what one step of a test changed in a branch site's database.
- [Masked clones](./masked-clones.md): tables from another environment, with [personal data and secrets masked](./masked-clones.md#what-is-masked), and [what masking doesn't promise](./masked-clones.md#limits).

## Safe mode

- [Safe mode levels](./safety.md#safe-mode-levels), from **Off** to **Read-only**, with a default for each environment.
- [The confirmation dialog](./safety.md#the-confirmation-dialog): every statement that needs your OK, exactly as it will run, and [the connection's name typed](./safety.md#typing-the-connection-name-on-production) on production.
- [Read-only connections](./safety.md#read-only-connections), checked by {brand} and by the database.
- [Knowing where you are](./safety.md#knowing-where-you-are): the environment badge, the window title and colours.

## Switching from another app

Bring your connections over and find your way around: from [TablePlus](./migrate/tableplus.md), [DBeaver](./migrate/dbeaver.md), [Beekeeper Studio](./migrate/beekeeper-studio.md) or [Sequel Ace](./migrate/sequel-ace.md).

## Shared with the rest of {brand}

- [Projects and environments](../guide/projects.md): link connections to a Project's environments.
- [The safety ladder](../guide/safety.md): environments, protected environments and team rules across every applet.
- [Settings](../guide/settings.md), including the editor, the data grid, connections, history and safety, and [keyboard shortcuts](../shortcuts.md).

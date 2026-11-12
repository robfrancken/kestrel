# Getting started

This page takes you from a fresh install to your first open connection, then shows how to reach a production database safely over SSH. If you haven't installed {brand} yet, start with [Install](./install.md).

## Home

When {brand} opens, it shows [Home](./guide/home.md): your Projects, databases, servers and recent activity in one place. The first time, it welcomes you with three ways to start: **Connect a database**, **Import connections** from another app, or **Open a folder as a Project**.

<DocsScreenshot name="home-first-run" alt="Welcome to {brand}, with three cards: Connect a database, Import connections and Open a folder as a Project" caption="Home, the first time" />

You can come back to Home any time with the {brand} mark at the top of the applet rail on the left, or <kbd>⌥⌘0</kbd> on macOS and <kbd>Ctrl+Alt+0</kbd> on Windows and Linux. [The window](./guide/window.md) explains the rest of the window: the title bar, the rail, tabs and the status bar.

## The start page

Click **{applet.database}** in the applet rail (or press <kbd>⌥⌘1</kbd> / <kbd>Ctrl+Alt+1</kbd>) for its start page, where your saved connections live. The first time, it helps you make your first connection:

<DocsScreenshot name="database-first-run" alt="The start page before any connection: a tile for each database engine, a box to paste a connection URL, and the apps to import connections from" caption="The start page: Connect your first database" light-only />

- click an engine's tile (**ClickHouse**, **CockroachDB**, **DuckDB**, **libSQL / Turso**, **MySQL**, **MariaDB**, **PostgreSQL**, **Amazon Redshift** or **SQLite**) to open the connection form for it;
- paste a connection URL into **Or paste a connection URL** and click **Continue** to open the form filled in;
- or import connections from TablePlus, DBeaver, Beekeeper Studio or Sequel Ace (see [Switching to {brand}](./database/migrate/tableplus.md)).

**Add a database**, or <kbd>⌘N</kbd> on macOS and <kbd>Ctrl+N</kbd> on Windows and Linux, opens the form from anywhere in {applet.database}.

## Your first connection

1. Choose the kind of database: PostgreSQL, MySQL, MariaDB or SQLite, or **More…** for CockroachDB, Amazon Redshift (a preview), libSQL / Turso, DuckDB and ClickHouse.
2. Fill in the fields. For a server that's usually **Host**, **User**, **Password** and **Database**; the **Port** is under **More** if it isn't the usual one. For SQLite it's the **Database file**, for DuckDB the **Database or data file**, and for libSQL / Turso the **Host** and an **Auth token**.
3. Give the connection a **Name**, and choose its **Environment**: local, development, testing, staging or production.
4. Click **Test**. {brand} tries each step of the connection and shows which one worked and which one failed.
5. Click **Save and open**. Or click **Save**, then open the connection from the start page: click its name, or select it and press <kbd>Enter</kbd>.

<DocsScreenshot name="connection-form" alt="The Add a database page for a PostgreSQL connection, with its name, host, database, user, password and environment" caption="The connection form" light-only />

::: tip Have a connection URL?
Paste it into the **Host** field, or open **Fill in from a URL**, paste it and click **Fill in**. {brand} fills the form from URLs such as `postgresql://user@db.example.com:5432/shop?sslmode=require`, including options like `sslmode`.
:::

You can also skip saving: **File → Quick connect…** takes a URL or a SQLite file. A URL opens the form already filled in, and you confirm with **Save and connect**. {brand} never connects to a URL without asking.

While a connection opens, a dialog shows what it's doing (**Opening the SSH tunnel…**, **Connecting…**). If it fails, you can **Try again** or **Edit connection**.

Once it's open, the sidebar shows the connection's objects. [Navigation](./database/navigation.md) explains how to find your way around, and [Connections and SSH](./database/connections.md) covers every option of the form. Once you have a few connections, the start page lists them, each Project's first:

<DocsScreenshot name="database-start" alt="The Databases page: Add a database, a Find a database box, and the list of databases with the shop project's first" caption="The start page" />

## Reaching production safely over SSH

Production databases usually sit behind a bastion host and deserve extra care. {brand} handles both.

### 1. Tag it as production

Set the connection's **Environment** to **production**. That changes three things:

- **Safe mode.** Unless you choose otherwise, production connections use **Confirm writes**: {brand} shows you the exact statements and asks before anything that changes data. Local, development and testing connections confirm only destructive statements, such as `DROP` or a `DELETE` without a `WHERE`.
- **Typed confirmation.** Before a destructive statement runs on production, you type the connection's name to confirm.
- **Visible cues.** The status bar shows a red **PRODUCTION** badge, the whole title bar is tinted red, and a solid red line runs along the top of the window. You can't mistake it for your local copy.

You can pick another level under **Safe mode**, including **Read-only**, which refuses anything that isn't a read, in the app and in the database itself. [Safe mode](./database/safety.md) explains every level.

You can also give a connection a **Colour**. On local, development and testing, the dot on its environment badge takes that colour; on staging, the title bar's tint and the line along the top do. Production is always red.

### 2. Add the SSH tunnel

1. In the connection form, open **SSH tunnel** and turn on **Connect through SSH**.
2. Fill in the bastion's **Host**, **Port** and **User**, or type an **SSH config alias** from your `~/.ssh/config`.
3. Leave **Authentication** on **Automatic (like OpenSSH)**: it tries your SSH agent, then your keys, then asks for a password. Or choose **SSH agent**, **Private key**, **Password** or **Keyboard-interactive** yourself.
4. Need to go through more than one bastion? Click **Add hop** (up to five). {brand} connects through each hop in order.
5. In the main fields, enter the database **Host** as the bastion sees it, for example `10.0.0.5` or `db.internal`.

<DocsScreenshot name="connection-ssh" alt="The SSH tunnel section of the connection form with two hops" caption="The connection form: SSH tunnel" light-only />

### 3. Test it and check the host key

Click **Test**. The steps show each SSH hop, then the TCP connection, TLS, authentication and **Ready**.

<DocsScreenshot name="test-connection" alt="The test results, with each SSH hop and connection step marked as succeeded" caption="Test connection" />

The first time you reach a bastion, {brand} asks **Trust this SSH server?** and shows the server's key fingerprint. Check it with the server's administrator, then choose **Accept and save**, or **Accept once** to trust it only this time. If you can't check it, cancel.

If a server's key ever changes, {brand} refuses to connect. That can mean someone is intercepting the connection. [Known hosts](./database/connections.md#known-hosts) explains what to do.

### 4. Open it

Save, then open the connection. Every statement you run now goes through safe mode first, and the production badge stays in sight the whole time.

## Next steps

- [Connections and SSH](./database/connections.md): groups, TLS, passwords, startup SQL and every SSH option.
- [Navigation](./database/navigation.md): the object tree and Open Anything.
- [Projects and environments](./guide/projects.md): group a codebase's databases, servers and environments, and switch between them from the title bar.
- [The command palette](./guide/command-palette.md) and [keyboard shortcuts](./shortcuts.md).

# Getting started

This page takes you from a fresh install to your first open connection, then shows how to reach a production database safely over SSH. If you haven't installed {brand} yet, start with [Install](./install.md).

## Home

When {brand} opens, it shows [Home](./guide/home.md): your Projects, databases, servers and recent activity in one place. The first time, it welcomes you with three ways to start: connect a database, import connections from another app, or create a project. You can come back to it any time with the {brand} mark at the top of the applet rail, or <kbd>⌥⌘0</kbd> on macOS and <kbd>Ctrl+Alt+0</kbd> on Windows and Linux.

## The welcome view

Click **{applet.database}** in the applet rail (or press <kbd>⌥⌘1</kbd> / <kbd>Ctrl+Alt+1</kbd>) for the welcome view: your saved connections, grouped the way you like, with a **Recent** strip of the ones you used last. The first time, it's empty and reads **No connections yet**.

<DocsScreenshot name="welcome" alt="The welcome view with saved connections in groups and a Recent strip" />

From here you can:

- click **New connection**, or press <kbd>⌘N</kbd> on macOS or <kbd>Ctrl+N</kbd> on Windows and Linux;
- click **Import…** to load a {brand} connection file;
- click **Import from other apps…** to bring over connections from TablePlus, DBeaver, Beekeeper Studio or Sequel Ace (see [Switching to {brand}](./migrate/tableplus.md));
- search your connections by name, host or database.

## Your first connection

1. Click **New connection**.
2. Choose the **Database engine**: PostgreSQL, MySQL, MariaDB or SQLite.
3. Fill in the fields. For a server that's usually **Host**, **Port**, **User**, **Password** and **Database**. For SQLite it's the **Database file**.
4. Give the connection a **Name**, and choose its **Environment**: local, development, testing, staging or production.
5. Click **Test**. {brand} tries each step of the connection and shows which one worked and which one failed.
6. Click **Save**, then double-click the connection on the welcome view, or select it and press <kbd>Enter</kbd>.

<DocsScreenshot name="connection-form" alt="The New connection form with the engine, host, port, user and password fields" />

::: tip Have a connection URL?
Paste it into the **Host** field, or open **Import from URL**, paste it and click **Fill in**. {brand} fills the form from URLs such as `postgresql://user@db.example.com:5432/shop?sslmode=require`, including options like `sslmode`.
:::

You can also skip saving: **File → Quick connect…** takes a URL or a SQLite file. A URL opens the form already filled in, and you confirm with **Save and connect**. {brand} never connects to a URL without asking.

While a connection opens, a dialog shows what it's doing (**Opening the SSH tunnel…**, **Connecting…**). If it fails, you can **Try again** or **Edit connection**.

Once it's open, the sidebar shows the connection's objects. [Navigation](./guide/navigation.md) explains how to find your way around.

## Reaching production safely over SSH

Production databases usually sit behind a bastion host and deserve extra care. {brand} handles both.

### 1. Tag it as production

Set the connection's **Environment** to **production**. That changes three things:

- **Safe mode.** Unless you choose otherwise, production connections use **Confirm writes**: {brand} shows you the exact statements and asks before anything that changes data. Local, development and testing connections confirm only destructive statements, such as `DROP` or a `DELETE` without a `WHERE`.
- **Typed confirmation.** Before a destructive statement runs on production, you type the connection's name to confirm.
- **Visible cues.** The status bar shows a red **PRODUCTION** badge, and the window title ends in "— production". You can't mistake it for your local copy.

You can pick another level under **Safe mode**, including **Read-only**, which refuses anything that isn't a read, in the app and in the database itself. [Safety](./guide/safety.md) explains every level.

You can also give the connection a **Colour**. Its environment badge uses that colour instead of the environment's, except on production, which is always red.

### 2. Add the SSH tunnel

1. In the connection form, open **SSH tunnel** and turn on **Connect through SSH**.
2. Fill in the bastion's **Host**, **Port** and **User**, or type an **SSH config alias** from your `~/.ssh/config`.
3. Leave **Authentication** on **Automatic (like OpenSSH)**: it tries your SSH agent, then your keys, then asks for a password. Or choose **SSH agent**, **Private key**, **Password** or **Keyboard-interactive** yourself.
4. Need to go through more than one bastion? Click **Add hop** (up to five). {brand} connects through each hop in order.
5. In the main fields, enter the database **Host** as the bastion sees it, for example `10.0.0.5` or `db.internal`.

<DocsScreenshot name="connection-ssh" alt="The SSH tunnel section with two hops" />

### 3. Test it and check the host key

Click **Test**. The steps show each SSH hop, then the TCP connection, TLS, authentication and **Ready**.

<DocsScreenshot name="test-connection" alt="The test results, with each SSH hop and connection step marked as succeeded" />

The first time you reach a bastion, {brand} asks **Trust this SSH server?** and shows the server's key fingerprint. Check it with the server's administrator, then choose **Accept and save**, or **Accept once** to trust it only this time. If you can't check it, cancel.

If a server's key ever changes, {brand} refuses to connect. That can mean someone is intercepting the connection. [Connections and SSH](./guide/connections-and-ssh.md#known-hosts) explains what to do.

### 4. Open it

Save, then open the connection. Every statement you run now goes through safe mode first, and the production badge stays in sight the whole time.

## Next steps

- [Connections and SSH](./guide/connections-and-ssh.md): groups, TLS, passwords and every SSH option.
- [Navigation](./guide/navigation.md): the object tree, Open Anything and the command palette.
- [Keyboard shortcuts](./shortcuts.md).

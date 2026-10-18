# Connections and SSH

A connection is everything {brand} needs to reach one database server or file: the address, the user, TLS, an optional SSH tunnel, and how careful to be with it. This page covers creating and organising connections, passwords, TLS, SSH and opening connections in other ways.

## Saved connections

{applet.database}'s start page lists your saved connections in their groups, with columns for **Name**, **Where**, **Safety** and **Last used**. Each row shows the engine, the name and an environment badge, where it points (with a mark for an SSH tunnel and for TLS), the safety level it runs at, and when you last used it. A group's header shows how many connections it holds and dots for their environments; connections outside any group are listed under **Not in a group**.

<DocsScreenshot name="welcome" alt="The start page: recent connections, then saved connections in their groups, with imports and shortcuts beside them" />

- **Create:** click **New connection** or press <kbd>⌘N</kbd> / <kbd>Ctrl+N</kbd>. To create one inside a group, click the **+** on the group's header.
- **Edit, duplicate, move, export or delete:** right-click a connection, or click its actions button, and choose **Edit…**, **Duplicate**, **Move to group**, **Export…** or **Delete…**. Deleting a connection also deletes its saved passwords.
- **Groups:** click the **New group** button beside **Import**. Groups can hold other groups. Click a group's header to collapse or expand it. Right-click a group for **New group inside**, **Rename…** and **Delete group…**. Deleting a group keeps its connections: they move up a level.
- **Reorder:** drag connections and groups to move them, into a group or between rows.
- **Search and filter:** type in **Search connections by name, host or database**, or pick an environment beside it (**All**, **Production**, **Staging** and the others you use, each with its count). While you search or filter, the list is titled **Results** and says how many match.

With the keyboard: the arrow keys move through the list, <kbd>→</kbd> and <kbd>←</kbd> expand and collapse groups, <kbd>Enter</kbd> connects, <kbd>F2</kbd> edits or renames, <kbd>Delete</kbd> deletes, and <kbd>Shift+F10</kbd> opens the row's menu.

**Jump back in** shows the four connections you opened most recently. Click one to open it, or use its **New query** and **Browse tables** buttons to open it and go straight to a query tab or to [Open anything](navigation.md). Beside the list, **This project** shows the connections linked to the Project you're working in, **Bring your connections** lists the other apps {brand} found connections in, and **Keyboard** shows a few shortcuts.

**Your first connection.** With no connections yet, the start page offers one tile per database engine: click one to open the connection form with that engine chosen. Or paste a connection URL and click **Continue** to open the form filled in. A password in the URL is set to **Ask every time**, so it is only saved if you choose **Store**.

## The connection form

<DocsScreenshot name="connection-form" alt="The connection form" />

- **Database engine:** PostgreSQL, MySQL, MariaDB or SQLite. The fields below change with the engine. Less common options sit under **Advanced**.
- **Name** and **Group:** how the connection appears on the start page.
- **Environment:** local, development, testing, staging or production. It sets the default safe mode and the colour of the environment badge.
- **Safe mode:** **Use environment default**, or a level of your own. See [Safety](./safety.md).
- **Colour:** a colour for the badge, or **No colour (use the environment's)**.

Fields marked with an asterisk are required, and {brand} checks them as you type, for example that a port is between 1 and 65535.

### Paste a connection URL

Paste a URL into the **Host** field, or open **Import from URL**, paste it and click **Fill in**. {brand} understands `postgres://`, `postgresql://`, `mysql://`, `mariadb://` and `sqlite://` URLs, and plain file paths for SQLite. Query options such as `sslmode` fill in the matching fields.

## Passwords and other secrets

Passwords, SSH passwords and key passphrases are encrypted with your operating system's secret storage: the Keychain on macOS, the Data Protection API on Windows, and the keyring (such as GNOME Keyring or KWallet) on Linux. {brand} never stores them in plain text and never shows a saved one again:

- A saved password appears as **Saved — type to replace**. Type to replace it, or click **Delete the saved value** to remove it when you save.
- Under **When to ask**, choose **Store** to save it, or **Ask every time** to be asked each time you connect. When {brand} asks, you can tick **Remember it** to save it from then on.
- Exported connection files never contain passwords or passphrases.

::: warning Linux without a keyring
If no keyring is running, {brand} can't protect saved passwords well, and the form says so. New passwords are then asked for every time unless you choose to store them. Install and unlock a keyring, then restart {brand}. See [Troubleshooting](../troubleshooting.md).
:::

## TLS

Open **TLS** in the form and choose a **Mode**:

| Mode                                        | What it does                                                             |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| **Off**                                     | Never use TLS                                                            |
| **Prefer**                                  | Use TLS when the server offers it                                        |
| **Require**                                 | Always use TLS, without checking the server's certificate                |
| **Require and verify the CA**               | Check that a trusted authority signed the server's certificate           |
| **Require and verify the CA and host name** | Also check that the certificate matches the host name. The safest choice |

For the verify modes, choose a **CA certificate** file if your server uses its own authority. If the server asks for a client certificate, choose the **Client certificate** and **Client key** files.

## SSH tunnels

Open **SSH tunnel** and turn on **Connect through SSH**. {brand} then reaches the database through one or more SSH servers, often called bastions or jump hosts.

<DocsScreenshot name="connection-ssh" alt="The SSH tunnel section with two hops" />

For each hop, enter the **Host**, **Port** and **User**, or an **SSH config alias**: a `Host` entry from your `~/.ssh/config`. Its settings, including `ProxyJump`, apply, and anything you type in the other fields wins over them.

**Authentication** can be:

| Method                       | What it does                                                                                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Automatic (like OpenSSH)** | Tries your SSH agent, then your key files, then keyboard-interactive, then asks for a password             |
| **SSH agent**                | Uses keys from your agent: `ssh-agent` on macOS and Linux, Pageant or the Windows OpenSSH agent on Windows |
| **Private key**              | A **Private key file**, with its **Key passphrase** if it has one                                          |
| **Password**                 | An **SSH password**                                                                                        |
| **Keyboard-interactive**     | Answers the server's questions, such as a two-factor code, in a dialog titled **The SSH server asks**      |

**Several hops:** click **Add hop**, up to five. {brand} connects through them in order, and you can reorder them with **Move hop up** and **Move hop down**.

In the main fields, enter the database host as the last hop sees it, such as `localhost` or `10.0.0.5`.

**Staying connected:** {brand} sends keepalive messages through the tunnel every 15 seconds, and reconnects on its own if the tunnel drops. You can change the interval in **Settings → Connections → SSH keepalive**.

### Known hosts

{brand} checks every SSH server's host key, so you know you're talking to the right machine.

- **A new server:** {brand} asks **Trust this SSH server?** and shows its key type and fingerprint. Check the fingerprint with the server's administrator, then choose **Accept and save**, or **Accept once** to trust it only for now.
- **A changed key:** {brand} refuses to connect, every time. A changed key can mean someone is intercepting the connection. If the administrator confirms the key really changed, remove the old key (below), connect again and check the new fingerprint.

To see the keys {brand} trusts, choose **Connection → Manage known SSH hosts**, or **Manage known SSH hosts** in the start page's **More actions** menu. Keys you saved in {brand} can be removed there. Keys from your own `~/.ssh/known_hosts` are trusted too, and shown read-only: {brand} never changes that file.

## Test a connection

Click **Test** in the form. {brand} goes through each step and shows which ones **succeeded**, **failed** or were **skipped**:

1. **SSH hop 1**, **SSH hop 2** and so on, if there's a tunnel;
2. **TCP connection**;
3. **TLS**;
4. **Authentication**;
5. **Ready**, with the server's version.

<DocsScreenshot name="test-connection" alt="Test results listing each step" />

When a step fails, a hint suggests what to check, such as the user name and password, or the TLS mode and CA certificate. [Troubleshooting](../troubleshooting.md) has more.

## Open a connection

Click a connection's name, double-click its row, select it and press <kbd>Enter</kbd>, or click it under **Jump back in**. A dialog shows the progress (**Opening the SSH tunnel…**, **Connecting…**). If it fails, choose **Try again** or **Edit connection**.

**More than one at a time.** Each window works with one connection, and you can open as many windows as you like. Right-click a connection and choose **Open in new window**, or press <kbd>⇧⌘N</kbd> / <kbd>Ctrl+Shift+N</kbd> for a new window. Each connection can have many tabs.

## Quick connect

**File → Quick connect…** takes a connection URL or the path to a SQLite file:

- A **URL** opens the connection form, filled in but not saved. Check it, then click **Save and connect**. {brand} never connects to a URL without asking.
- A **SQLite file** opens straight away. If you've saved a connection for that file, {brand} uses it; otherwise it saves a new one.

## From the command line

Run {brand}'s command with a URL or a file path, and it does the same as Quick connect. [Install](../install.md#command-line-tool) says how to put the command on your `PATH`. If {brand} is already running, the request goes to the open window. A URL always opens a filled-in form first; it never connects silently.

Opening `.sqlite`, `.sqlite3`, `.db` and `.db3` files by double-clicking them in your file manager is coming with the installers.

## Export and import connection files

To share connections with a teammate or move them to another computer:

- **Export:** choose **Export connections…** from the start page's **More actions** menu for all connections, or choose **Export…** on one connection. Passwords and passphrases are never exported.
- **Import:** click **Import**, choose **Import a file…** and pick a {brand} connection file. Anything that can't be imported is listed with the reason.

To bring connections over from TablePlus, DBeaver, Beekeeper Studio or Sequel Ace, click **Import** next to the app under **Bring your connections**, or choose **Import → Import from other apps…**. The [migration guides](../migrate/tableplus.md) walk through it.

<DocsScreenshot name="import-connections" alt="The Import connections wizard listing apps found on this computer" />

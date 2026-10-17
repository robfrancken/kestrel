# Settings

Open settings with <kbd>⌘,</kbd> on macOS or <kbd>Ctrl+,</kbd> on Windows and Linux, or from the **File** menu. Changes apply straight away; there's no Save button.

<DocsScreenshot name="settings" alt="The settings window with the General section open" />

- **Search settings** at the top of the list finds a setting by its name or its key, across every section.
- Each setting changed from its default has **Reset to default** next to it.
- **Export settings** and **Import settings**, at the bottom of the list, save your settings to a `settings.json` file and load them on another computer. An import changes nothing if any value in the file is wrong, and tells you which one.

## General

| Setting                                            | What it does                                                                                                      |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Restore tabs on startup**                        | Reopen the tabs you had open when {brand} last closed.                                                            |
| **Confirm closing a tab with an open transaction** | Ask before closing a tab whose transaction hasn't been committed or rolled back.                                  |
| **Check for updates**                              | Ask GitHub for a newer version when {brand} starts. Turn it off and {brand} never contacts GitHub.                |
| **Update channel**                                 | **Stable** or **Beta**. Beta gets new features earlier, with more risk of bugs.                                   |
| **Editor command**                                 | How {brand} opens a file in your editor. See [Opening files in your editor](#opening-files-in-your-editor).       |
| **System notifications**                           | Show a notification from your operating system when a long job finishes while no {brand} window is focused.       |
| **Project timeline**                               | How long each Project keeps its timeline: days, and at most how many entries (90 days, 5,000 entries by default). |

### Opening files in your editor

Some hand-offs open a file in your own editor, at the right line: a file a failed deploy names, for example. {brand} runs the **Editor command** you set, without a shell: it splits the command into words (quotes group words), and replaces `{path}`, `{line}` and `{column}` in each word, so a path with spaces or shell characters stays one argument. Without `{path}`, the path is added at the end.

| Editor       | Editor command                   |
| ------------ | -------------------------------- |
| VS Code      | `code -g {path}:{line}:{column}` |
| PhpStorm     | `phpstorm --line {line} {path}`  |
| Sublime Text | `subl {path}:{line}`             |

A path relative to a Project, or on a server, opens the same file in the Project's folder; {brand} never opens a file outside that folder this way. If no command is set, {brand} offers to set one.

## Appearance

| Setting                 | What it does                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| **Theme**               | **System**, **Light** or **Dark**. System follows your operating system's light or dark mode. |
| **Shape**               | **Crisp** or **Soft** corners on cards, buttons and fields.                                   |
| **Density**             | **Compact** fits more rows and controls on screen; **Comfortable** gives them more room.      |
| **Interface font size** | Text size of menus, lists and dialogs, in pixels.                                             |
| **Reduced motion**      | Turn off animations, even when your operating system doesn't ask for that.                    |

To switch between light and dark quickly, run **Toggle light and dark theme** from the command palette.

## Editor

| Setting                          | What it does                                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Editor font family**           | Leave empty to use the system monospace font.                                                                 |
| **Editor font size**             | In pixels.                                                                                                    |
| **Tab size**                     | Spaces per indentation level.                                                                                 |
| **Line numbers**                 | Show line numbers in the SQL editor.                                                                          |
| **Word wrap**                    | Wrap long lines instead of scrolling sideways.                                                                |
| **Autocomplete**                 | Suggest keywords, tables and columns as you type.                                                             |
| **Key bindings**                 | **Default**, or **Vim** for Vim's modes and commands in query tabs. See [Vim mode](./sql-editor.md#vim-mode). |
| **Keyword case when formatting** | How Format SQL writes keywords such as `SELECT`: **UPPER CASE**, **lower case** or **Keep as typed**.         |

## Data grid

| Setting                   | What it does                                                        |
| ------------------------- | ------------------------------------------------------------------- |
| **Grid font family**      | Leave empty to use the system monospace font.                       |
| **Grid font size**        | In pixels.                                                          |
| **NULL text**             | What a NULL cell shows.                                             |
| **Page size**             | Rows loaded per page when browsing a table (1,000 by default).      |
| **Row numbers**           | Show a row number column.                                           |
| **Alternate row shading** | Shade every other row.                                              |
| **Maximum result rows**   | Stop reading a query result after this many rows. 0 means no limit. |
| **Stop on error**         | When running several statements, stop at the first one that fails.  |
| **Statement timeout**     | Cancel a statement after this many seconds. 0 means no timeout.     |

## Connections

| Setting                             | What it does                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Connect timeout**                 | Seconds to wait for a database or SSH host to answer.                                             |
| **SSH keepalive**                   | Seconds between keepalive messages on SSH tunnels. A tunnel that misses three replies reconnects. |
| **Maximum sessions per connection** | Database sessions one connection may open at once.                                                |

## History

| Setting              | What it does                                              |
| -------------------- | --------------------------------------------------------- |
| **Keep history for** | Days to keep query history. 0 keeps it forever.           |
| **Maximum entries**  | Oldest entries are removed beyond this. 0 means no limit. |

**Clear all history** deletes the query history of every connection. It asks first, and it can't be undone.

## Safety

| Setting                                                               | What it does                                                                              |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Default safe mode per environment**                                 | The level used by connections whose safe mode is **Use environment default**.             |
| **Type the connection name for destructive statements on production** | Asks you to type the connection's name before a destructive statement runs on production. |

[Safety](./safety.md) explains the levels.

## Protected environments

How careful {brand} is before a risky action outside SQL: running code, deploying, provisioning servers.

| Setting or action             | What it does                                                                                                                                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rung per environment**      | For each environment and kind of action (write, destructive, run code, deploy, provision): **Allow**, **Confirm**, **Preview first**, **Type the name** or **Block**. A rung looser than the default says so. |
| **Code runs start read-only** | Per environment: code runs start in a read-only transaction, and writing needs a dry run first. On for production. Takes effect with the code applet's run levels.                                            |
| **Reset to defaults**         | Puts the whole ladder back to its defaults.                                                                                                                                                                   |
| **Team floors**               | With a Project open, the rungs its project file sets for each of its environments, and where each rung came from. Read-only: edit the project file to change them.                                            |

SQL in {applet.database} follows each connection's safe mode instead; team floors only make it stricter. [The safety ladder](./safety.md#the-safety-ladder-every-applet-every-risky-action) explains the rungs and team floors.

## Keyboard shortcuts

Every action in {brand} is a command, and every command can have a shortcut. This section lists them all, with their current keys. The [keyboard shortcuts page](../shortcuts.md) lists the defaults.

- **Search by command or shortcut** filters the list.
- **Change** records a new shortcut: press the keys, or Escape to cancel.
- If the keys already belong to another command, {brand} says so. Choose **Use it for …** to move the shortcut, or **Keep it for …** to leave it where it was.
- **Remove shortcut** removes a command's shortcut. **Reset** puts back its default.
- **Reset all shortcuts** puts every shortcut back to its default.

Shortcuts you've changed are marked **Custom**. They are saved with your settings, so **Export settings** takes them along.

## Privacy and diagnostics

{brand} has no telemetry. It connects only to what you configured or explicitly started: your databases, your SSH hosts and Servers and, if **Check for updates** is on, GitHub. **Network**, below, lists each host.

| Setting or action    | What it does                                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Log level**        | How much detail goes into the local log files: **Errors only**, **Warnings and errors**, **Information** or **Debug (verbose)**. Secrets are never logged. |
| **Open logs folder** | Shows the log files in your file manager. Logs stay on your computer.                                                                                      |
| **Copy diagnostics** | Copies text for a bug report: versions, your operating system, the secret storage in use, and recent log lines. Passwords and other secrets are removed.   |
| **Secret storage**   | Shows how saved passwords and keys are encrypted: the macOS keychain, Windows DPAPI, or your Linux keyring.                                                |

If the Linux secret storage is weak or missing, this section says so and what to do. See [secret storage on Linux](../troubleshooting.md#secret-storage-on-linux).

## Network

Every host {brand} has connected to, or tried to reach, grouped by applet. It's kept on your computer and never sent anywhere.

| Column                        | What it shows                                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| **Host**                      | The host and port. Never a path, a user name or a password.                                              |
| **Reason**                    | Why {brand} connected: a database, an SSH hop, a Server, a backup or restore tool, the update check.     |
| **Configured by**             | What asked for it: a connection, a Server, the update check. A connection you've deleted says so.        |
| **First seen**, **Last used** | When {brand} first and last connected there.                                                             |
| **Connections**, **Blocked**  | How many connections it made, and how many attempts it refused.                                          |
| **Status**                    | **Allowed** while what configured the host still needs it; **Not allowed** once it's changed or deleted. |

{brand} blocks a connection to any host nothing you configured needs, and the error offers **Open Network ledger**. Change a connection's host, or delete the connection, and its old row stays but is no longer allowed.

- **Open** goes to what configured the row: the connection's settings, or **General** for the update check.
- **Refresh** reloads the list.
- **Export…** saves it as a JSON file, for an audit.

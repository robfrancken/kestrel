# Switching from Beekeeper Studio

{brand} covers what you use Beekeeper Studio for, and everything is free: import and export, editing query results, foreign-key lookups, and backup and restore included.

## Bring your connections

{brand} reads Beekeeper Studio's saved connections from its database file. It reads a copy, so Beekeeper Studio is left exactly as it was, and nothing leaves your computer.

1. **Choose an app:** on {applet.database}'s start page, click **Bring them in** in the note at the bottom of the list (or **Import** next to **Beekeeper Studio** under **Import from other apps**, before your first connection). Or choose **Bring in from other apps…** from the **···** menu in the start page's header, or run **Import connections from other apps…** from the command palette (<kbd>⌘K</kbd> or <kbd>Ctrl+K</kbd>), and pick **Beekeeper Studio**: {brand} shows how many connections it found. If your file is somewhere else, choose **Browse…**.
2. **Choose connections:** tick the ones you want. Connections to engines {brand} doesn't support yet, such as SQL Server or CockroachDB, are listed but can't be selected.
3. **Passwords:** Beekeeper Studio encrypts saved passwords in a way {brand} can't read, so they aren't imported. You'll be asked for each password, or SSH key passphrase, the first time you connect, and can save it then.
4. **Where to put them:** by default, a new group named "Beekeeper Studio". Your Beekeeper Studio folders become groups inside it.
5. **Done:** {brand} lists what it imported, what it skipped and why, and which connections will ask for a password.

### Where Beekeeper Studio keeps its connections

| System  | File                                                    |
| ------- | ------------------------------------------------------- |
| macOS   | `~/Library/Application Support/beekeeper-studio/app.db` |
| Windows | `%APPDATA%\beekeeper-studio\app.db`                     |
| Linux   | `~/.config/beekeeper-studio/app.db`                     |

### What comes across

| Beekeeper Studio                                                 | In {brand}                                                                              |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Name, host, port, user, default database                         | The same                                                                                |
| Socket path, when it's turned on                                 | The same                                                                                |
| PostgreSQL, MySQL, MariaDB, SQLite (with its file)               | The same engine                                                                         |
| Other engines                                                    | Listed, not imported                                                                    |
| Label colour                                                     | The connection's colour                                                                 |
| Read-only mode                                                   | Safe mode **Read-only**                                                                 |
| Folders                                                          | Groups inside the "Beekeeper Studio" group                                              |
| SSL, with "reject unauthorised" on                               | TLS **Require and verify the CA and host name**, with the CA, certificate and key files |
| SSL, with "reject unauthorised" off                              | TLS **Require**                                                                         |
| SSH tunnel with an agent, a key file or a user name and password | An SSH hop with the same settings                                                       |
| SSH tunnel with a bastion host                                   | Two SSH hops: the bastion first, then the SSH host                                      |
| Passwords and key passphrases                                    | Not imported: asked for when you connect                                                |

Beekeeper Studio has no environments, so imported connections are **development**. Set production connections to **production** in the connection form: {brand} then asks before changes to them. See [Safety](../safety.md).

Check the imported connections with **Test** in the connection form; it shows each step, from each SSH hop to the login.

## Finding your way around

| In Beekeeper Studio       | In {brand}                                                                                                                                                                              |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The sidebar's entity list | The object tree, with every kind of object: tables, views, materialized views, functions, procedures, triggers, sequences and types. Toggle it with <kbd>⌘B</kbd> or <kbd>Ctrl+B</kbd>. |
| Quick search              | **Open anything…**: <kbd>⌘P</kbd> or <kbd>Ctrl+P</kbd>                                                                                                                                  |
| Query tabs                | Query tabs in the [SQL editor](../sql-editor.md): run the current statement with <kbd>⌘↩</kbd> or <kbd>Ctrl+Enter</kbd>, everything with <kbd>⇧⌘↩</kbd> or <kbd>Ctrl+Shift+Enter</kbd>  |
| Table view with filters   | The [data grid](../data-grid.md), with a filter builder and staged editing you review as SQL before committing                                                                          |
| Saved queries and history | [Saved queries](../history.md) in folders, and **Show query history**: <kbd>⇧⌘H</kbd> or <kbd>Ctrl+Shift+H</kbd>                                                                        |
| Structure tab             | [Structure](../structure.md), with a preview of the DDL before it runs                                                                                                                  |
| Import, export, backup    | [Import, export and backup](../import-export-backup.md)                                                                                                                                 |
| Settings                  | [Settings](../../guide/settings.md): <kbd>⌘,</kbd> or <kbd>Ctrl+,</kbd>                                                                                                                 |

Every shortcut can be changed in **Settings → Keyboard shortcuts**. The [keyboard shortcuts page](../../shortcuts.md) lists the defaults.

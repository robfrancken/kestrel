<!-- verify-after-merge: WP 2.3 (SQL editor shortcuts) -->

# Switching from TablePlus

{brand} will feel familiar if you use TablePlus: a dense, calm window, a fast grid, Open Anything and keyboard shortcuts for everything. The difference is that every feature is free, with no limit on tabs, windows or filters, and it runs equally well on Linux.

## Bring your connections

{brand} reads TablePlus's saved connections straight from its files. It only reads them: TablePlus is left as it was, and nothing leaves your computer.

1. On the welcome screen, click **Import from other apps…**, or run **Import connections from other apps…** from the command palette (<kbd>⇧⌘P</kbd> or <kbd>Ctrl+Shift+P</kbd>).
2. **Choose an app:** pick **TablePlus**. {brand} shows how many connections it found. If your file is somewhere else, choose **Choose file…**.
3. **Choose connections:** tick the ones you want. Connections to engines {brand} doesn't support yet, such as Redis, are listed but can't be selected.
4. **Passwords:** TablePlus keeps passwords in the system keychain, which {brand} can't read. You'll be asked for each password the first time you connect, and can save it then.
5. **Where to put them:** by default, a new group named "TablePlus". Your TablePlus groups become groups inside it.
6. **Done:** {brand} lists what it imported, what it skipped and why, and which connections will ask for a password.

<DocsScreenshot name="import-connections" alt="The import wizard listing connections found in TablePlus" />

### Where TablePlus keeps its connections

| System  | File                                                                                                                                 |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| macOS   | `~/Library/Application Support/com.tinyapp.TablePlus/Data/Connections.plist`, with its groups in `ConnectionGroups.plist` next to it |
| Windows | `%APPDATA%\com.tinyapp.TablePlus\Data\Connections.json`                                                                              |
| Linux   | TablePlus for Linux isn't supported. Copy the file from a Mac or Windows computer and use **Choose file…**.                          |

### What comes across

| TablePlus                                                      | In {brand}                                                                                                                                   |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, host, port, user, database, socket                       | The same                                                                                                                                     |
| PostgreSQL, MySQL, MariaDB, SQLite (with its file)             | The same engine                                                                                                                              |
| Other engines                                                  | Listed, not imported                                                                                                                         |
| Status colour                                                  | The connection's colour                                                                                                                      |
| Environment (local, development, testing, staging, production) | The same environment, which also sets the [safe mode](../guide/safety.md) default. Connections without one become development.               |
| Groups                                                         | Groups inside the "TablePlus" group                                                                                                          |
| SSL mode and key files                                         | TLS mode (preferred → **Prefer**, disabled → **Off**, required → **Require**, verify CA, verify full) with the CA, certificate and key files |
| Over SSH, with a password or a private key                     | One SSH hop with the same host, port, user and key file                                                                                      |
| Passwords                                                      | Not imported: asked for when you connect                                                                                                     |

Check the imported connections with **Test** in the connection form; it shows each step, from the SSH hop to the login.

## Finding your way around

| In TablePlus                     | In {brand}                                                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Open Anything (<kbd>⌘P</kbd>)    | **Open anything…**: <kbd>⌘P</kbd> or <kbd>Ctrl+P</kbd>. Finds tables, views, functions, saved queries, connections and commands.                                               |
| Switch database (<kbd>⌘K</kbd>)  | **Switch database**: <kbd>⌘K</kbd> or <kbd>Ctrl+K</kbd>                                                                                                                        |
| The left sidebar                 | The object tree. Toggle it with <kbd>⌘B</kbd> or <kbd>Ctrl+B</kbd>.                                                                                                            |
| Connection colour and tag        | Colour and environment. Production connections are marked in red and ask before changes.                                                                                       |
| Safe mode                        | [Safe mode levels](../guide/safety.md) per connection, from **Off** to **Read-only**                                                                                           |
| Editing cells, then ⌘S to commit | Staged editing in the [data grid](../guide/data-grid.md): review the exact SQL, then commit in one transaction or discard                                                      |
| Filters                          | The filter builder, with nested AND/OR conditions and as many filters as you like                                                                                              |
| SQL editor                       | The [SQL editor](../guide/sql-editor.md): run the current statement with <kbd>⌘↩</kbd> or <kbd>Ctrl+Enter</kbd>, everything with <kbd>⇧⌘↩</kbd> or <kbd>Ctrl+Shift+Enter</kbd> |
| Query history                    | **Show query history**: <kbd>⇧⌘H</kbd> or <kbd>Ctrl+Shift+H</kbd>                                                                                                              |
| Console log                      | **Toggle console log**: <kbd>⇧⌘L</kbd> or <kbd>Ctrl+Shift+L</kbd>. Shows every statement {brand} sends, including its own.                                                     |
| Structure view                   | [Structure](../guide/structure.md), with a preview of the DDL before it runs                                                                                                   |
| Import and export                | [Import, export and backup](../guide/import-export-backup.md), with backup and restore through each engine's own tools                                                         |
| Preferences (<kbd>⌘,</kbd>)      | [Settings](../guide/settings.md): <kbd>⌘,</kbd> or <kbd>Ctrl+,</kbd>                                                                                                           |

Every shortcut can be changed in **Settings → Keyboard shortcuts**, so you can set any key back to what your fingers expect. The [keyboard shortcuts page](../shortcuts.md) lists the defaults.

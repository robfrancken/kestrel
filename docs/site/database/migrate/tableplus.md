# Switching from TablePlus

{brand} will feel familiar if you use TablePlus: a dense, calm window, a fast grid, Open Anything and keyboard shortcuts for everything. The difference is that every feature is free, with no limit on tabs, windows or filters, and it runs equally well on Linux.

## Bring your connections

{brand} reads TablePlus's saved connections straight from its files. It only reads them: TablePlus is left as it was, and nothing leaves your computer.

1. **Choose an app:** on {applet.database}'s start page, click **Bring them in** in the note at the bottom of the list (or **Import** next to **TablePlus** under **Import from other apps**, before your first connection). Or choose **Bring in from other apps…** from the **···** menu in the start page's header, or run **Import connections from other apps…** from the command palette (<kbd>⌘K</kbd> or <kbd>Ctrl+K</kbd>), and pick **TablePlus**: {brand} shows how many connections it found. If your file is somewhere else, choose **Browse…**.
2. **Choose connections:** tick the ones you want. Connections to engines {brand} doesn't support yet, such as Redis, are listed but can't be selected.
3. **Passwords:** TablePlus keeps passwords in the system keychain, which {brand} can't read. You'll be asked for each password the first time you connect, and can save it then.
4. **Where to put them:** by default, a new group named "TablePlus". Your TablePlus groups become groups inside it.
5. **Done:** {brand} lists what it imported, what it skipped and why, and which connections will ask for a password.

<DocsScreenshot name="import-connections" alt="The Import connections wizard at step 2, Choose connections, listing three connections found in TablePlus, one of which can't be imported" caption="Import connections: Choose connections" />

### Where TablePlus keeps its connections

| System  | File                                                                                                                                 |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| macOS   | `~/Library/Application Support/com.tinyapp.TablePlus/Data/Connections.plist`, with its groups in `ConnectionGroups.plist` next to it |
| Windows | `%APPDATA%\com.tinyapp.TablePlus\Data\Connections.json`                                                                              |
| Linux   | TablePlus for Linux isn't supported. Copy the file from a Mac or Windows computer and use **Browse…**.                               |

### What comes across

| TablePlus                                                      | In {brand}                                                                                                                                   |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, host, port, user, database, socket                       | The same                                                                                                                                     |
| PostgreSQL, MySQL, MariaDB, SQLite (with its file)             | The same engine                                                                                                                              |
| Other engines                                                  | Listed, not imported                                                                                                                         |
| Status colour                                                  | The connection's colour                                                                                                                      |
| Environment (local, development, testing, staging, production) | The same environment, which also sets the [safe mode](../safety.md) default. Connections without one become development.                     |
| Groups                                                         | Groups inside the "TablePlus" group                                                                                                          |
| SSL mode and key files                                         | TLS mode (preferred → **Prefer**, disabled → **Off**, required → **Require**, verify CA, verify full) with the CA, certificate and key files |
| Over SSH, with a password or a private key                     | One SSH hop with the same host, port, user and key file                                                                                      |
| Passwords                                                      | Not imported: asked for when you connect                                                                                                     |

Check the imported connections with **Test** in the connection form; it shows each step, from the SSH hop to the login.

## Finding your way around

| In TablePlus                     | In {brand}                                                                                                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open Anything (<kbd>⌘P</kbd>)    | **Open anything…**: <kbd>⌘P</kbd> or <kbd>Ctrl+P</kbd>. Finds tables, views, functions, saved queries, connections and commands.                                           |
| Switch database (<kbd>⌘K</kbd>)  | **Switch database**: <kbd>⇧⌘O</kbd> or <kbd>Ctrl+Shift+O</kbd>                                                                                                             |
| The left sidebar                 | The object tree. Toggle it with <kbd>⌘B</kbd> or <kbd>Ctrl+B</kbd>.                                                                                                        |
| Connection colour and tag        | Colour and environment. Production connections are marked in red and ask before changes.                                                                                   |
| Safe mode                        | [Safe mode levels](../safety.md) per connection, from **Off** to **Read-only**                                                                                             |
| Editing cells, then ⌘S to commit | Staged editing in the [data grid](../data-grid.md): review the exact SQL, then commit in one transaction or discard                                                        |
| Filters                          | The filter builder, with nested AND/OR conditions and as many filters as you like                                                                                          |
| SQL editor                       | The [SQL editor](../sql-editor.md): run the current statement with <kbd>⌘↩</kbd> or <kbd>Ctrl+Enter</kbd>, everything with <kbd>⇧⌘↩</kbd> or <kbd>Ctrl+Shift+Enter</kbd>   |
| Query history                    | **Show query history**: <kbd>⇧⌘H</kbd> or <kbd>Ctrl+Shift+H</kbd>. See [History and saved queries](../history.md).                                                         |
| Console log                      | **Toggle console log**: <kbd>⇧⌘L</kbd> or <kbd>Ctrl+Shift+L</kbd>. Shows every statement {brand} sends, including its own. See [History and saved queries](../history.md). |
| Structure view                   | [Structure](../structure.md), with a preview of the DDL before it runs                                                                                                     |
| Import and export                | [Import, export and backup](../import-export-backup.md), with backup and restore through each engine's own tools                                                           |
| Preferences (<kbd>⌘,</kbd>)      | [Settings](../../guide/settings.md): <kbd>⌘,</kbd> or <kbd>Ctrl+,</kbd>                                                                                                    |

Every shortcut can be changed in **Settings → Keyboard shortcuts**, so you can set any key back to what your fingers expect. The [keyboard shortcuts page](../../shortcuts.md) lists the defaults.

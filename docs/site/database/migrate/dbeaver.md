# Switching from DBeaver

If you use DBeaver for PostgreSQL, MySQL, MariaDB or SQLite, {brand} gives you the same everyday tools in a lighter app that starts quickly: a fast grid with staged editing, a SQL editor, structure editing, import, export and backup. It's free too, with every feature included.

## Bring your connections

{brand} reads DBeaver's saved connections straight from its workspace. It only reads them: DBeaver is left as it was, and nothing leaves your computer.

1. **Choose an app:** on {applet.database}'s start page, click **Import** next to **DBeaver** under **Bring your connections** (or under **Import from other apps**, before your first connection). Or choose **Import → Import from other apps…** in the start page's header, or run **Import connections from other apps…** from the command palette (<kbd>⌘K</kbd> or <kbd>Ctrl+K</kbd>), and pick **DBeaver**: {brand} shows how many connections it found. If you use another workspace, choose **Browse…** and pick its `data-sources.json`.
2. **Choose connections:** tick the ones you want. Connections to engines {brand} doesn't support yet, such as Oracle, are listed but can't be selected.
3. **Passwords:** DBeaver saves passwords in a file it encrypts with a key anyone can look up, so {brand} can read them. Turn on **Also import saved passwords** to bring them over. They go straight into {brand}'s own encrypted secret store; you never see them. Leave it off and you'll be asked for each password the first time you connect.
4. **Where to put them:** by default, a new group named "DBeaver". Your DBeaver folders become groups inside it.
5. **Done:** {brand} lists what it imported, what it skipped and why, and which connections will ask for a password.

::: tip User names
DBeaver stores user names together with saved passwords. If you don't import passwords, some connections may arrive without a user name; the wizard warns you, and you can type it in the connection form.
:::

### Where DBeaver keeps its connections

| System  | File                                                                       |
| ------- | -------------------------------------------------------------------------- |
| macOS   | `~/Library/DBeaverData/workspace6/General/.dbeaver/data-sources.json`      |
| Windows | `%APPDATA%\DBeaverData\workspace6\General\.dbeaver\data-sources.json`      |
| Linux   | `~/.local/share/DBeaverData/workspace6/General/.dbeaver/data-sources.json` |

Saved user names and passwords are in `credentials-config.json` in the same folder. If you protect them with a DBeaver master password, {brand} can't read them and asks for the passwords instead.

### What comes across

| DBeaver                                                        | In {brand}                                                                                                                                                      |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, host, port, database, user                               | The same. Connections set up by JDBC URL take the host, port and database from the URL, SQL Server's `;databaseName=` too.                                      |
| PostgreSQL, MySQL, MariaDB, SQL Server, SQLite (with its file) | The same engine                                                                                                                                                 |
| Other drivers                                                  | Listed, not imported                                                                                                                                            |
| Connection type Development, Test, Production                  | Environment development, testing, production, which also sets the [safe mode](../safety.md) default. Custom types become development, with a warning.           |
| Folders                                                        | Groups inside the "DBeaver" group                                                                                                                               |
| SSL settings                                                   | TLS mode with the CA, certificate and key files                                                                                                                 |
| SSH tunnel with a password, a public key or an agent           | One SSH hop with the same host, port, user and key file. Jump servers aren't imported: the wizard warns you, and you add the extra hops in the connection form. |
| Saved passwords and SSH passwords or key passphrases           | Imported only if you turn on **Also import saved passwords**                                                                                                    |
| Bootstrap queries and other connection settings                | Not imported; the wizard lists them as a warning. Add bootstrap queries as [startup SQL](../connections.md#startup-sql) yourself.                               |

Check the imported connections with **Test** in the connection form; it shows each step, from the SSH hop to the login.

## Finding your way around

| In DBeaver                             | In {brand}                                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Database Navigator                     | The object tree. Toggle it with <kbd>⌘B</kbd> or <kbd>Ctrl+B</kbd>.                                                                                                      |
| Quick search for objects               | **Open anything…**: <kbd>⌘P</kbd> or <kbd>Ctrl+P</kbd>. Finds tables, views, functions, saved queries, connections and commands.                                         |
| Changing the active database           | **Switch database**: <kbd>⇧⌘O</kbd> or <kbd>Ctrl+Shift+O</kbd>                                                                                                           |
| SQL editor: execute statement / script | The [SQL editor](../sql-editor.md): run the current statement with <kbd>⌘↩</kbd> or <kbd>Ctrl+Enter</kbd>, everything with <kbd>⇧⌘↩</kbd> or <kbd>Ctrl+Shift+Enter</kbd> |
| Editing data, then Save                | Staged editing in the [data grid](../data-grid.md): review the exact SQL, then commit in one transaction or discard                                                      |
| Connection types and confirmations     | Environments and [safe mode](../safety.md). Production asks before changes, and can require typing the connection name.                                                  |
| Query manager                          | **Show query history**: <kbd>⇧⌘H</kbd> or <kbd>Ctrl+Shift+H</kbd>. See [History and saved queries](../history.md).                                                       |
| Scripts                                | Saved queries, in folders, for every connection or just one                                                                                                              |
| Data transfer                          | [Import, export and backup](../import-export-backup.md): CSV, TSV, JSON and SQL, and backup and restore with each engine's own tools                                     |
| ER diagrams                            | Not in {brand} yet                                                                                                                                                       |
| Preferences                            | [Settings](../../guide/settings.md): <kbd>⌘,</kbd> or <kbd>Ctrl+,</kbd>                                                                                                  |
| Command search                         | The command palette: <kbd>⌘K</kbd> or <kbd>Ctrl+K</kbd>                                                                                                                  |

Every shortcut can be changed in **Settings → Keyboard shortcuts**. The [keyboard shortcuts page](../../shortcuts.md) lists the defaults.

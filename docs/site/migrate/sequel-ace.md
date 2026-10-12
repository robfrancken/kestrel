<!-- verify-after-merge: WP 2.3 (SQL editor shortcuts) -->

# Switching from Sequel Ace

Sequel Ace is a Mac app for MySQL and MariaDB. {brand} works with both, and with PostgreSQL and SQLite too, on macOS, Windows and Linux.

## Bring your favourites

{brand} reads your Sequel Ace favourites straight from its file. It only reads them: Sequel Ace is left as it was, and nothing leaves your computer.

1. On the welcome screen, click **Import from other apps…**, or run **Import connections from other apps…** from the command palette (<kbd>⇧⌘P</kbd>).
2. **Choose an app:** pick **Sequel Ace**. {brand} shows how many favourites it found. If your file is somewhere else, choose **Choose file…**.
3. **Choose connections:** tick the ones you want.
4. **Passwords:** Sequel Ace keeps passwords in the macOS keychain, which {brand} can't read. You'll be asked for each password the first time you connect, and can save it then.
5. **Where to put them:** by default, a new group named "Sequel Ace". Your favourite groups become groups inside it.
6. **Done:** {brand} lists what it imported, what it skipped and why, and which connections will ask for a password.

<DocsScreenshot name="import-connections" alt="The import wizard listing favourites found in Sequel Ace" />

### Where Sequel Ace keeps its favourites

Sequel Ace runs only on macOS, and keeps its favourites in:

```
~/Library/Containers/com.sequel-ace.sequel-ace/Data/Library/Application Support/Sequel Ace/Data/Favorites.plist
```

On Windows or Linux, copy that file from your Mac and use **Choose file…**.

### What comes across

| Sequel Ace                                  | In {brand}                                                                                                                                                                       |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, host, port, user, database            | The same                                                                                                                                                                         |
| Standard (TCP/IP) and socket connections    | The same                                                                                                                                                                         |
| Every favourite                             | A **MySQL** connection. Sequel Ace doesn't record whether a server is MariaDB; MySQL connections work with MariaDB, or you can change the engine in the connection form.         |
| Colour                                      | The connection's colour                                                                                                                                                          |
| Groups                                      | Groups inside the "Sequel Ace" group                                                                                                                                             |
| SSH connections                             | One SSH hop with the same host, port and user. With a key file it uses that key; otherwise authentication is automatic, like OpenSSH (agent, your keys, then a password prompt). |
| SSL, with its CA, certificate and key files | TLS **Require**, with the same files                                                                                                                                             |
| Passwords                                   | Not imported: asked for when you connect                                                                                                                                         |

Sequel Ace has no environments, so imported connections are **development**. Set production connections to **production** in the connection form: {brand} then asks before changes to them. See [Safety](../guide/safety.md).

Check the imported connections with **Test** in the connection form; it shows each step, from the SSH hop to the login.

## Finding your way around

| In Sequel Ace     | In {brand}                                                                                                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database pop-up   | **Switch database**: <kbd>⌘K</kbd>                                                                                                                                                |
| Table list        | The object tree, which you can filter. Toggle it with <kbd>⌘B</kbd>.                                                                                                              |
| Content tab       | The [data grid](../guide/data-grid.md), with a filter builder and staged editing you review as SQL before committing                                                              |
| Structure tab     | [Structure](../guide/structure.md), with a preview of the DDL before it runs                                                                                                      |
| Query tab         | The [SQL editor](../guide/sql-editor.md): run the current statement with <kbd>⌘↩</kbd>, everything with <kbd>⇧⌘↩</kbd>. Each statement that returns rows gets its own result tab. |
| Query history     | **Show query history**: <kbd>⇧⌘H</kbd>                                                                                                                                            |
| Console           | **Toggle console log**: <kbd>⇧⌘L</kbd>                                                                                                                                            |
| Import and export | [Import, export and backup](../guide/import-export-backup.md)                                                                                                                     |
| Preferences       | [Settings](../guide/settings.md): <kbd>⌘,</kbd>                                                                                                                                   |
| —                 | **Open anything…** (<kbd>⌘P</kbd>) finds any table, view, saved query, connection or command                                                                                      |

Every shortcut can be changed in **Settings → Keyboard shortcuts**. The [keyboard shortcuts page](../shortcuts.md) lists the defaults.

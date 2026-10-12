<!-- verify-after-merge: WP 2.3 -->

# SQL editor

Write and run SQL in query tabs. Each tab has its own database session, its own results, and a draft that's saved as you type.

## Query tabs

Open a new query tab with <kbd>⌘T</kbd> on macOS or <kbd>Ctrl+T</kbd> on Windows and Linux, or from **Query → New query tab**. Tabs are called "Query 1", "Query 2" and so on; rename one with **Query → Rename query tab**.

You can also right-click a table in the sidebar:

- **New query** opens a tab with `SELECT * FROM` that table, limited to 100 rows.
- **Open in new query tab** opens an empty tab for that connection.

**Your work is saved continuously.** {brand} saves each tab's text within a second of your last change, along with the cursor and selection. Quit, restart or even crash, and your tabs come back as you left them.

Drag the divider between the editor and the results to resize them.

## Writing SQL

The editor highlights SQL in your database's dialect and completes as you type:

- keywords and functions;
- databases, schemas and tables from the connection;
- columns, including through table aliases (`o.` after `FROM orders o` lists the columns of `orders`).

Editor shortcuts:

| Action                                        | macOS          | Windows and Linux      |
| --------------------------------------------- | -------------- | ---------------------- |
| Find                                          | <kbd>⌘F</kbd>  | <kbd>Ctrl+F</kbd>      |
| Find and replace                              | <kbd>⌥⌘F</kbd> | <kbd>Ctrl+H</kbd>      |
| Select the next occurrence (multiple cursors) | <kbd>⌘D</kbd>  | <kbd>Ctrl+D</kbd>      |
| Toggle comment                                | <kbd>⌘/</kbd>  | <kbd>Ctrl+/</kbd>      |
| Format SQL                                    | <kbd>⇧⌥F</kbd> | <kbd>Shift+Alt+F</kbd> |

Hold <kbd>⌥</kbd> (Alt on Windows and Linux) and click to add more cursors. **Format** rewrites the whole tab in your database's dialect; choose upper or lower case keywords in [Settings](./settings.md).

You can change every shortcut in Settings. The [keyboard shortcuts page](../shortcuts.md) lists the defaults.

## Run queries

| Action                                            | macOS          | Windows and Linux           |
| ------------------------------------------------- | -------------- | --------------------------- |
| Run the statement at the cursor, or the selection | <kbd>⌘↩</kbd>  | <kbd>Ctrl+Enter</kbd>       |
| Run everything in the tab                         | <kbd>⇧⌘↩</kbd> | <kbd>Ctrl+Shift+Enter</kbd> |
| Cancel the running query                          | <kbd>⌘.</kbd>  | <kbd>Ctrl+.</kbd>           |
| Explain the statement at the cursor               | <kbd>⌥⌘E</kbd> | <kbd>Ctrl+Alt+E</kbd>       |

The same actions are on the toolbar above the editor: **Run**, **Run all**, **Cancel**, **Explain**, **Format** and **Save query**.

{brand} finds the statement at the cursor for you, so you don't need to select it. If the connection's safe mode asks for confirmation, a dialog lists the statements before they run. See [Safety](./safety.md).

**Explain** shows the database's query plan as text, without running the query.

## Results

Every statement that returns rows gets its own result tab, named after the statement. A **Messages** tab lists every statement that ran, with its status, rows affected, duration and any notices from the server.

- **Results stream in.** You see the first rows straight away, with a live row count and timer. Cancel at any time.
- **Each new run replaces the previous results.** To keep a result, click **Pin result** on its tab.
- **Very large results** stop at the row limit in Settings, and the result says so.
- Sort, filter, copy and edit results as described in [Data grid and editing](./data-grid.md#query-results).
- **Export…** on the result's toolbar saves it to a file. See [Import, export and backup](./import-export-backup.md).

## Errors

When a statement fails, the Messages tab shows the database's own error message. If the database reports where the error is, the editor underlines that spot; click **Jump to error** to go there. The mark disappears when you edit that part of the query.

## Database, schema and transactions

Each query tab has its own session with the database, so a setting or transaction in one tab doesn't affect another.

- Use the **Database** and **Schema** pickers in the toolbar to choose where the tab's queries run.
- The toolbar shows the connection's safe-mode level and the session's transaction state: **No transaction**, **Transaction open** or **Transaction failed**.
- On a read-only connection, a banner above the editor reminds you that writes will be rejected.
- If you close a tab while a transaction is open, {brand} asks whether to **Commit and close**, **Roll back and close**, or **Keep open**.

## History, saved queries and the console

Every statement you run is kept in your query history, you can save queries in folders, and the console log shows every statement {brand} sends. See [History, saved queries and the console log](./navigation.md#history-saved-queries-and-the-console-log).

To save the current tab, press <kbd>⌘S</kbd> on macOS or <kbd>Ctrl+S</kbd> on Windows and Linux. A tab opened from a saved query has **Save** to update it and **Save as…** to make a copy.

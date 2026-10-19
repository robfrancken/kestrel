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

## Vim mode

To edit with Vim's keys, choose **Vim** in **Settings → Editor → Key bindings**. Open query tabs switch at once, and your text, cursor and undo history stay as they were. Choose **Default** to switch back. Other places that show SQL, such as dialogs and the connection form, keep the default keys, so <kbd>Esc</kbd> and <kbd>Enter</kbd> still answer the dialog.

- **Modes.** Normal, insert and visual modes, with motions, operators, counts, registers, marks, macros, `/` and `?` search, `.` to repeat, and `u` and <kbd>Ctrl+R</kbd> to undo and redo. A status line under the editor shows the mode and the keys typed so far, and screen readers announce it.
- **Commands.** `:w` saves the tab, as <kbd>⌘S</kbd> or <kbd>Ctrl+S</kbd> does: a tab opened from a [SQL file](#sql-files) writes the file, a tab opened from a saved query updates it, and a new tab asks for a name. `:q` closes the tab, asking first when it needs to (an open transaction, for example). `:wq` and `:x` save, then close the tab once the save went through. No command runs a program or opens a file.
- **Clipboard.** The `+` and `*` registers are the system clipboard: `"+yy` copies the line and `"+p` pastes. Plain `y` and `p` use Vim's own register and leave the clipboard alone.
- **{brand}'s shortcuts keep working in every mode.** A key bound to one of {brand}'s commands goes to {brand}: on Windows and Linux, <kbd>Ctrl+W</kbd> still closes the tab and <kbd>Ctrl+T</kbd> still opens one. Every other key goes to Vim, the editor's own shortcuts included (<kbd>Ctrl+F</kbd> and <kbd>Ctrl+D</kbd> page and scroll). Run, Run all and Format keep their keys in every mode.
- **Windows and Linux.** <kbd>Ctrl+C</kbd>, <kbd>Ctrl+X</kbd> and <kbd>Ctrl+V</kbd> stay copy, cut and paste, so visual block mode is <kbd>Ctrl+Q</kbd>. To give a key such as <kbd>Ctrl+B</kbd> (page up) to Vim, remove the shortcut of the command that uses it (**Toggle sidebar**) in **Settings → Keyboard shortcuts**.
- **macOS.** {brand}'s shortcuts use <kbd>⌘</kbd> and Vim's use <kbd>Ctrl</kbd>, so they don't clash; <kbd>Ctrl+V</kbd> starts visual block mode.
- **<kbd>Ctrl+O</kbd> on Windows and Linux** opens a SQL file, so Vim's jump back doesn't get it. To give it to Vim, remove the shortcut of **Open SQL file…** in **Settings → Keyboard shortcuts**.
- **Leaving the editor from the keyboard.** <kbd>Ctrl+M</kbd> (<kbd>⇧⌥M</kbd> on macOS) switches <kbd>Tab</kbd> between indenting and moving the focus out of the editor, in every mode.

## SQL files

A query tab can edit a `.sql` file on disk instead of a saved query. Open one with <kbd>⌘O</kbd> on macOS or <kbd>Ctrl+O</kbd> on Windows and Linux, or from **File → Open SQL file…**; you can pick several files at once. The file opens in a tab named after it. A file that's already open in this connection comes to the front instead, and an empty new query tab is replaced.

| Action                      | macOS          | Windows and Linux       | Also in            |
| --------------------------- | -------------- | ----------------------- | ------------------ |
| Open SQL file…              | <kbd>⌘O</kbd>  | <kbd>Ctrl+O</kbd>       | File menu          |
| Open recent SQL file…       |                |                         | File menu          |
| Save the file               | <kbd>⌘S</kbd>  | <kbd>Ctrl+S</kbd>       | File menu          |
| Save as file…               | <kbd>⇧⌘S</kbd> | <kbd>Ctrl+Shift+S</kbd> | File menu          |
| Reveal in folder            |                |                         | File and tab menus |
| Copy file path, Revert file |                |                         | File and tab menus |

- **Saving.** <kbd>⌘S</kbd> writes the file. In a new query tab it still saves a saved query; use **Save as file…** to save the tab as a file instead. The tab then edits that file; a saved query it came from stays as it was. New files are UTF-8, with LF line endings on macOS and Linux and CRLF on Windows.
- **Unsaved changes** put a dot on the tab in place of its close button. Hover over the tab to see the file's full path.
- **Quitting never asks.** Unsaved changes are kept with the tab and come back when you start {brand} again, even after a crash, and even when **Restore tabs on startup** is off in **Settings → General**: then only the files with unsaved changes come back, and a message offers to open their connection. Closing a tab with unsaved changes asks **Save**, **Don't save** or **Cancel**; after **Don't save**, **Reopen closed tab** brings the changes back.
- **Changes made in another editor.** {brand} checks the file when you switch to its tab, when you come back to the window, and when you save. A tab without unsaved changes reloads the file and says so; <kbd>⌘Z</kbd> brings your previous text back. A tab with unsaved changes is never overwritten: a bar offers **Reload** or **Keep my version** (your next save replaces the file). A save that finds a newer version on disk writes nothing and offers **Overwrite**, **Reload** or **Cancel**. A file that's gone offers **Save**, **Save as file…** or **Close**.
- **Encodings and line endings.** {brand} reads UTF-8 (with or without a byte order mark) and UTF-16, and saves the file the way it found it, byte for byte. The bar under the toolbar shows which, such as "UTF-8 · LF". Mixed line endings are saved as the most common one. Other encodings and binary files can't be opened.
- **Recent files.** **Open recent SQL file…** lists the last 20 files you opened or saved, newest first, with **Clear list**. A file that's gone is removed from the list when you pick it.
- **Folders.** The open and save dialogs start in the folder of the tab's file, else the last folder you used for SQL files in the active Project, the Project's folder, or the last folder you used.
- **Limits.** Files up to 5 MB open in the editor; use **File → Run SQL file…** for larger ones. {brand}'s own folders (its data, its temporary files and the app itself) can't be opened or saved to. A save replaces the file in one step, so a crash leaves the old file or the new one; a symbolic link stays a link and the file it points to is written, but a hard link becomes a separate file.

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

To save the current tab, press <kbd>⌘S</kbd> on macOS or <kbd>Ctrl+S</kbd> on Windows and Linux. A tab opened from a saved query has **Save** to update it and **Save as…** to make a copy. A tab opened from a file saves the file (see [SQL files](#sql-files)).

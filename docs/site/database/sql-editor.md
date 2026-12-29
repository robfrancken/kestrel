<!-- verify-after-merge: WP 2.3 -->

# SQL editor

Write and run SQL in query tabs. Each tab has its own database session, its own results, and a draft that's saved as you type.

## Query tabs

Open a new query tab with <kbd>⌘T</kbd> on macOS or <kbd>Ctrl+T</kbd> on Windows and Linux, from **Query → New query tab**, or with **New query tab** when no tabs are open. Tabs are called "Query 1", "Query 2" and so on; rename one with **Query → Rename query tab…**.

You can also right-click a table or view in the sidebar:

- **New query** opens a tab with `SELECT * FROM` that table, limited to 100 rows.
- **Open in new query tab** does the same and runs it at once.

A query tab can also edit a `.sql` file on disk: see [SQL files](./sql-files.md).

**Your work is saved continuously.** {brand} saves each tab's text within a second of your last change, along with the cursor and selection. Quit, restart or even crash, and your tabs come back as you left them.

Drag the divider between the editor and the results to resize them.

## Writing SQL

The editor highlights SQL in your database's dialect and completes as you type:

- keywords and functions;
- databases, schemas and tables from the connection;
- columns, including through table aliases (`o.` after `FROM orders o` lists the columns of `orders`).

<DocsScreenshot name="query-autocomplete" alt="A query tab with WHERE o.st typed after FROM orders o, and the completion list offering status (order_status) and customer_id (integer)" caption="A query tab: completing a column" />

Turn completion off with **Suggestions** in [Settings → Code editor](../guide/settings.md#code-editor).

Editor shortcuts:

| Action                                        | macOS          | Windows and Linux      |
| --------------------------------------------- | -------------- | ---------------------- |
| Find                                          | <kbd>⌘F</kbd>  | <kbd>Ctrl+F</kbd>      |
| Find and replace                              | <kbd>⌥⌘F</kbd> | <kbd>Ctrl+H</kbd>      |
| Select the next occurrence (multiple cursors) | <kbd>⌘D</kbd>  | <kbd>Ctrl+D</kbd>      |
| Toggle comment                                | <kbd>⌘/</kbd>  | <kbd>Ctrl+/</kbd>      |
| Format SQL                                    | <kbd>⇧⌥F</kbd> | <kbd>Shift+Alt+F</kbd> |

Hold <kbd>⌥</kbd> (Alt on Windows and Linux) and click to add more cursors. **Format** rewrites the whole tab in your database's dialect; choose **UPPER CASE**, **lower case** or **Keep as typed** keywords with **Keywords** in [Settings → Code editor](../guide/settings.md#code-editor).

You can change every shortcut in [Settings → Keyboard shortcuts](../guide/settings.md#keyboard-shortcuts). The [keyboard shortcuts page](../shortcuts.md) lists the defaults.

## Vim mode

To edit with Vim's keys, choose **Vim** for **Keys** in [Settings → Code editor](../guide/settings.md#code-editor). Open query tabs switch at once, and your text, cursor and undo history stay as they were. Choose **Default** to switch back. Other places that show SQL, such as dialogs and the connection form, keep the default keys, so <kbd>Esc</kbd> and <kbd>Enter</kbd> still answer the dialog.

<DocsScreenshot name="vim-mode" alt="A query tab in Vim mode with four lines selected in visual line mode, and the status line under the editor reading --VISUAL LINE--" caption="A query tab in Vim mode" light-only />

- **Modes.** Normal, insert and visual modes, with motions, operators, counts, registers, marks, macros, `/` and `?` search, `.` to repeat, and `u` and <kbd>Ctrl+R</kbd> to undo and redo. A status line under the editor shows the mode and the keys typed so far, and screen readers announce it.
- **Commands.** `:w` saves the tab, as <kbd>⌘S</kbd> or <kbd>Ctrl+S</kbd> does: a tab opened from a [SQL file](./sql-files.md) writes the file, a tab opened from a saved query updates it, and a new tab asks for a name. `:q` closes the tab, asking first when it needs to (an open transaction, for example). `:wq` and `:x` save, then close the tab once the save went through. No command runs a program or opens a file.
- **Clipboard.** The `+` and `*` registers are the system clipboard: `"+yy` copies the line and `"+p` pastes. Plain `y` and `p` use Vim's own register and leave the clipboard alone.
- **{brand}'s shortcuts keep working in every mode.** A key bound to one of {brand}'s commands goes to {brand}: on Windows and Linux, <kbd>Ctrl+W</kbd> still closes the tab and <kbd>Ctrl+T</kbd> still opens one. Every other key goes to Vim, the editor's own shortcuts included (<kbd>Ctrl+F</kbd> and <kbd>Ctrl+D</kbd> page and scroll). Run, Run all and Format keep their keys in every mode.
- **Windows and Linux.** <kbd>Ctrl+C</kbd>, <kbd>Ctrl+X</kbd> and <kbd>Ctrl+V</kbd> stay copy, cut and paste, so visual block mode is <kbd>Ctrl+Q</kbd>. To give a key such as <kbd>Ctrl+B</kbd> (page up) to Vim, remove the shortcut of the command that uses it (**Toggle sidebar**) in **Settings → Keyboard shortcuts**.
- **macOS.** {brand}'s shortcuts use <kbd>⌘</kbd> and Vim's use <kbd>Ctrl</kbd>, so they don't clash; <kbd>Ctrl+V</kbd> starts visual block mode.
- **<kbd>Ctrl+O</kbd> on Windows and Linux** opens a [SQL file](./sql-files.md), so Vim's jump back doesn't get it. To give it to Vim, remove the shortcut of **Open SQL file…** in **Settings → Keyboard shortcuts**.
- **Leaving the editor from the keyboard.** <kbd>Ctrl+M</kbd> (<kbd>⇧⌥M</kbd> on macOS) switches <kbd>Tab</kbd> between indenting and moving the focus out of the editor, in every mode.

## Run queries

| Action                                            | macOS          | Windows and Linux           |
| ------------------------------------------------- | -------------- | --------------------------- |
| Run the statement at the cursor, or the selection | <kbd>⌘↩</kbd>  | <kbd>Ctrl+Enter</kbd>       |
| Run everything in the tab                         | <kbd>⇧⌘↩</kbd> | <kbd>Ctrl+Shift+Enter</kbd> |
| Cancel the running query                          | <kbd>⌘.</kbd>  | <kbd>Ctrl+.</kbd>           |
| Explain the statement at the cursor               | <kbd>⌥⌘E</kbd> | <kbd>Ctrl+Alt+E</kbd>       |

**Run**, above the editor, runs the selection or the statement at the cursor, and **Cancel** shows beside it while a run goes. The query's **···** menu (**More for this query**) holds **Run all** (every statement in the editor, in order), **Explain**, **Format** and **Save query**, and the AI actions when [AI](../guide/ai.md) is on. All of them are in the **Query** menu too.

{brand} finds the statement at the cursor for you, so you don't need to select it. If the connection's safe mode asks for confirmation, a dialog lists the statements before they run. See [Safe mode](./safety.md).

**Explain** shows how the database would run the statement as a [visual plan](./query-plans.md), in a **Plan** tab beside the results, without running it. **Explain as text**, in the **Query** menu and the command palette, runs the engine's own `EXPLAIN` and shows its output as a result.

Two settings in [Settings → Code editor](../guide/settings.md#code-editor) change how statements run: **Stop at the first error** (on by default) stops a run of several statements at the first one that fails, and **Time limit** cancels a statement that runs longer than you allow.

## Results

Every statement that returns rows gets its own result tab, named after the statement, such as "SELECT … customers". A **Messages** tab lists every statement that ran, with its status, rows affected, duration and any notices from the server. The summary on the right says how the run finished and how long it took.

<DocsScreenshot name="query-results" alt="A query tab on prod-eu with two SELECT statements, run with Run all: result tabs SELECT … customers and SELECT … orders, and Messages, with the customers result showing 100 rows" caption="A query tab with results" light-only />

- **Results stream in.** You see the first rows straight away, with a live row count and timer. Cancel at any time.
- **Each new run replaces the previous results.** To keep a result, click **Pin result** on its tab.
- **Very large results** stop at **Maximum result rows** in [Settings → Data grid](../guide/settings.md#data-grid), 1,000,000 by default, and the result says so.
- Sort, filter, copy and edit results as described in [Data grid and editing](./data-grid.md#query-results).
- **Export…** on the result's bar saves it to a file. To export everything a statement returns without loading it into a tab first, put the cursor in it (or select it) and choose **Query → Export results…**. See [Import, export and backup](./import-export-backup.md#export-data).

## Errors

When a statement fails, the run finishes with errors and the Messages tab shows the database's own error message and code. If the database reports where the error is, the editor marks the line and underlines that spot; click **Jump to error** to go there. The mark disappears when you edit that part of the query.

<DocsScreenshot name="query-error" alt="A query tab where the second statement failed: FROM custmers underlined in the editor, and the Messages tab showing Succeeded for the first statement, Failed for the second with relation &quot;custmers&quot; does not exist, and Jump to error" caption="A query tab: the Messages tab after an error" light-only />

## Database, schema and transactions

Each query tab has its own session with the database, so a setting or transaction in one tab doesn't affect another.

- Use the **Database** and **Schema** pickers in the toolbar to choose where the tab's queries run.
- The toolbar shows the connection's safe-mode level, such as **Safe mode: Confirm writes**, and the session's transaction state: **No transaction**, **Transaction open** or **Transaction failed**.
- On a read-only connection, a banner above the editor says "Read-only connection: writes will be rejected".
- If you close a tab while a transaction is open, {brand} asks whether to **Commit and close**, **Roll back and close**, or **Keep open**. Quitting asks too, with **Commit and quit** and **Roll back and quit**: the tab's text comes back on the next start, but the transaction doesn't.

## History, saved queries and the console

Every statement you run is kept in your query history, you can save queries in folders, and the console log shows every statement {brand} sends. See [History and saved queries](./history.md).

To save the current tab as a saved query, press <kbd>⌘S</kbd> on macOS or <kbd>Ctrl+S</kbd> on Windows and Linux, or click **Save query**. A tab opened from a saved query has **Save** to update it and **Save as…** to make a copy. A tab opened from a file saves the file (see [SQL files](./sql-files.md)).

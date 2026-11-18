# History and saved queries

{applet.database} keeps every statement you run in your query history, lets you keep the queries you want in folders, and shows every statement it sends to the database in the console log. History and saved queries are tabs of the right panel, and the console log is a tab of the bottom panel (see [The sidebar and panels](../guide/window.md#the-sidebar-and-panels)).

## Query history

Every statement you run is recorded. Press <kbd>⇧⌘H</kbd> on macOS or <kbd>Ctrl+Shift+H</kbd> on Windows and Linux, or choose **View → Show query history**, to open the **History** panel.

<DocsScreenshot name="history" alt="The History panel beside a query tab: Search history…, the connection, status and date filters, and five statements with their connection, time and duration, the newest first, one marked as failed" caption="The History panel" />

- **Search history…** finds statements by their text.
- Filter by **Connection**, **Status** (**Succeeded**, **Failed** or **Cancelled**) and **Date** (**Any time**, **Today**, **Last 7 days** or **Last 30 days**).
- Each entry shows the connection, when it ran, how long it took and how many rows it returned or changed. A failed statement has a red mark.
- An entry's buttons: **Open SQL in a new query tab on its connection**, **Insert SQL at the editor's cursor** (into the query tab you're in), **Copy SQL** and **Delete entry from history**.
- **Clear this connection's history** and **Clear all history**, at the top, delete entries for good, after asking.

New statements appear at the top while the panel is open. The list loads more as you scroll, down to "End of history". How long history is kept, and how many entries, is set in [Settings → History](../guide/settings.md#history).

## Saved queries

Queries you want to keep live in the **Saved queries** panel: choose **View → Show saved queries**.

To save a query, press <kbd>⌘S</kbd> on macOS or <kbd>Ctrl+S</kbd> on Windows and Linux in its query tab, or click **Save query** on the tab's toolbar. Give it a **Name**, a **Folder** (or **Top level**), and choose where it's **Available in**: **All connections**, or **Only _connection_** (the tab's connection, by name).

<DocsScreenshot name="save-query" alt="The Save query dialog over a query tab: Name Paid orders, newest first, Folder Reports, Available in All connections, Cancel and Save" caption="Save query" light-only />

A tab you open from a saved query has **Save** on its toolbar to update the query, and **Save as…** to save a copy under a new name. When the dialog updates a saved query (**Update saved query**), its button reads **Replace saved query**: it overwrites the saved SQL with the editor's, and saves it to the folder and connection you choose. To keep a query in a `.sql` file instead, see [SQL files](./sql-files.md).

<DocsScreenshot name="saved-queries" alt="The Saved queries panel beside a query tab: the folder Reports with the subfolder Monthly, three saved queries with where each is available (All connections or prod-eu), and buttons to open, move, rename and delete each one" caption="The Saved queries panel" light-only />

In the panel you can:

- search by name or SQL with **Search saved queries…**;
- open a query in a new tab with **Open in new query tab**, or by pressing <kbd>Enter</kbd>;
- organise queries in folders: **New folder**, **Rename…**, **Move saved query to a folder** (**Move folder into another folder** for a folder) and **Delete…**, or drag queries and folders where you want them;
- press <kbd>F2</kbd> to rename and <kbd>Delete</kbd> to delete.

Each query shows where it's available: **All connections**, or the name of its connection. Deleting a folder keeps its queries: they move to the folder above. Saved queries also show up in [Open Anything](./navigation.md#open-anything).

## The console log

The **Console log** panel lists every statement {brand} sends to the database for this connection: what you run in the editor, the SQL behind grid edits and structure changes, imports, the connection's startup SQL, and the queries {brand} runs itself to load the object tree and table pages. Press <kbd>⇧⌘L</kbd> on macOS or <kbd>Ctrl+Shift+L</kbd> on Windows and Linux, or choose **View → Toggle console log**, to show or hide it.

<DocsScreenshot name="console-log" alt="The Console log tab of the bottom panel under a query tab: All origins and Any status filters, 2 statements, one from App loading the orders table and one from Editor, each with its time, duration, rows and SQL" caption="The console log" light-only />

Each row shows the time, where the statement came from, its status, how long it took, the rows, the SQL and any error. You can:

- filter by **Origin** (**Editor**, **Grid**, **Structure**, **Import**, **SQL file**, **Restore**, **Startup** or **App**) and **Status**;
- **Copy SQL** from any row;
- **Clear console** for this connection.

The console keeps the last 5,000 statements in each window, and isn't saved when you close {brand}.

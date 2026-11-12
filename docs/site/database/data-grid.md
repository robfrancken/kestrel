<!-- verify-after-merge: WP 2.2 -->
<!-- verify-after-merge: WP 3.1 -->
<!-- verify-after-merge: WP 10.1 -->

# Data grid and editing

The data grid shows table data and query results. It stays smooth with a million rows, shows every value exactly as the database stores it, and lets you stage edits and review the SQL before anything changes.

## Open a table

Double-click a table, view or materialized view in the sidebar, or right-click it and choose **Open data**. You can also find it with Open Anything (<kbd>⌘P</kbd> on macOS, <kbd>Ctrl+P</kbd> on Windows and Linux).

The table opens in its own tab, the table browser. The toolbar at the top has refresh, filters, the columns menu, add row, duplicate and delete on the left, and **Export…** and **Open table structure** on the right. The status line at the bottom shows which rows you're looking at, the total count, how long the query took and the exact SQL that fetched the page (hover over it to read it all, click it to copy it), with the page controls beside it.

<DocsScreenshot name="table-browser" alt="The orders table in the table browser, filtered to total ≥ 1000 and sorted by total from the highest, with page 1 of 20 in the status line" caption="The table browser" />

## Pages and row counts

Tables load one page at a time, so even huge tables open quickly. A page holds 1,000 rows; change the page size with **Rows per page** in the status line, or with **Page size** in [Settings → Data grid](../guide/settings.md#data-grid).

- Move between pages with the first, previous, next and last buttons, or type a page number.
- The total row count starts as an estimate from the database's statistics ("About 2,000 rows"). Click **Count exactly** to run a real count.
- Refresh the page with <kbd>⌘R</kbd> on macOS, or <kbd>Ctrl+R</kbd> or <kbd>F5</kbd> on Windows and Linux.

## Sort

Click a column header to sort by it, and click again to reverse. Hold <kbd>⇧</kbd> (Shift) while clicking to add more columns to the sort. For a table, the database does the sorting, so the order covers every row, not just the page you see.

## Filter

Open the filter bar with **Filter rows** in the toolbar, or with <kbd>⌘F</kbd> on macOS or <kbd>Ctrl+F</kbd> on Windows and Linux.

- **Add condition** adds a column, an operator and a value. The operators fit the column's type: text gets "contains" and "starts with", numbers and dates get ranges, and every column gets "is NULL".
- **Add group** nests conditions, and each group matches **All of** them (AND) or **Any of** them (OR).
- Tick or untick a condition to switch it on or off without deleting it.
- **Add SQL condition** takes a piece of SQL for anything the builder can't express, such as `price * quantity > 100`.
- Press <kbd>Enter</kbd> or click **Apply all**. A condition's own **Apply** applies just that one, and **Clear filters** removes them all. **Show SQL** shows the exact query the filters produce.

For a quick filter, right-click a cell and choose **Filter where … = this value**, **≠ this value** or **is NULL**. A column header's filter button opens the filter bar on that column.

Filters stay with the tab, so they're still there after a restart.

## Columns

Drag a column's edge to resize it, and drag its header to move it. Use the columns menu in the toolbar to show, hide and pin columns, or **Reset layout**. {brand} remembers the layout for each table.

## Edit data

Edits are staged first. Nothing changes in the database until you review the SQL and save.

- **Edit a cell:** select it and press <kbd>Enter</kbd> or <kbd>F2</kbd>, or just start typing.
- **Add a row:** <kbd>⌘I</kbd> on macOS, <kbd>Ctrl+I</kbd> on Windows and Linux. New rows appear at the end.
- **Duplicate or delete rows:** select them and use **Duplicate selected rows** or **Mark selected rows for deletion** in the toolbar, or the right-click menu. Both only stage the change until you save. Click a row's number to select the whole row, and Shift-click another to select the rows between.
- **Set NULL or DEFAULT:** right-click the cell.
- **Paste** a block of cells copied from a spreadsheet or another grid. It fills existing rows first, and any extra rows become new rows.
- **Paste as new rows:** <kbd>⇧⌘V</kbd> on macOS, <kbd>Ctrl+Shift+V</kbd> on Windows and Linux, or **Paste as new rows…** in the right-click menu. See [Paste as new rows](#paste-as-new-rows).
- **Edit several rows at once:** select them and use the row detail panel. See [Edit several rows](#edit-several-rows).
- **Undo and redo** staged changes with <kbd>⌘Z</kbd> and <kbd>⇧⌘Z</kbd> on macOS, or <kbd>Ctrl+Z</kbd> and <kbd>Ctrl+Shift+Z</kbd> (or <kbd>Ctrl+Y</kbd>) on Windows and Linux.

Changed cells are highlighted, rows marked for deletion are struck through, and the header says how many changes are waiting, such as **3 changes aren't saved yet.**, with **Undo changes** (it asks first, and this can't be undone) and **Review 3 changes**. {brand} warns you about problems it can see in advance, such as a new row that leaves a required column empty.

<DocsScreenshot name="table-edit" alt="The orders table with two changed cells highlighted, row 6 struck through for deletion, and 3 changes aren't saved yet, Undo changes and Review 3 changes in the header" caption="The table browser, with changes waiting" light-only />

### Review and save

Click **Review 3 changes**, or press <kbd>⌘S</kbd> on macOS or <kbd>Ctrl+S</kbd> on Windows and Linux. **Save 3 changes to orders?** lists each change, and **Show the SQL that runs** shows every statement exactly as it will run. **Save 3 changes** runs them all in one transaction: either every change is saved or none is. **Keep editing** goes back to the grid with the changes still staged, and **Undo changes** throws them away.

<DocsScreenshot name="table-review" alt="Save 3 changes to orders?, listing two changed values and a deleted row, with the SQL shown: a DELETE and two UPDATE statements, and Keep editing, Undo changes and Save 3 changes" caption="Saving changes" light-only />

On a production connection, or when safe mode asks for it, you confirm before the changes run. See [Safe mode](./safety.md).

If you close the tab, or change the page, sort or filters, with changes still waiting, {brand} asks **Save changes to orders?**: **Review changes**, **Undo changes**, or **Cancel** to keep them.

### Edit several rows

Select two or more rows, then open the row detail panel: right-click and choose **Edit 12 rows…**, or press <kbd>Space</kbd>. The panel says how many rows it edits ("Editing 3 rows") and edits them all together.

<DocsScreenshot name="bulk-edit" alt="Three rows of orders selected, and the row detail panel editing 3 rows: shipped_on set to 2026-10-14 on all of them, the other fields showing (multiple values), and id marked unique: one value per row" caption="Row detail: editing 3 rows" light-only />

- A field shows the value when every selected row has the same one, and **(multiple values)** when they differ, with its NULL box half-checked.
- Change a field, and that one value is staged on every selected row. Fields you leave alone don't change. One undo puts all the rows back.
- The review lists one `UPDATE` per row, each finding its row by its key, and commit runs them in one transaction.
- Primary-key columns, and columns with a unique constraint or unique index of their own, are read-only here ("unique: one value per row"): one value on several rows can't satisfy them. Columns that are part of a unique key with several columns can still be changed; the database checks them when you commit, and if it refuses, everything stays staged.
- Rows marked for deletion are left out, and the panel says how many. New rows that aren't committed yet take the value too.
- You can edit up to 10,000 rows at a time. With more selected, the panel asks you to select fewer.

If the rows you selected change while you're typing in a field, that edit is dropped rather than applied to rows you didn't mean.

### Paste as new rows

To add rows copied from a spreadsheet or another tool, press <kbd>⇧⌘V</kbd> on macOS or <kbd>Ctrl+Shift+V</kbd> on Windows and Linux while the grid has focus, or right-click (also below the last row) and choose **Paste as new rows…**. A preview opens before anything is staged:

<DocsScreenshot name="paste-rows" alt="Paste 6 rows into customers: First row is a header ticked, three clipboard columns mapped to full_name, email and loyalty_points, a preview of the first rows, and one row skipped because loyalty_points is not a number" caption="Paste as new rows" light-only />

- **First row is a header** is ticked when the first copied line names the grid's columns. Untick it if that line is data.
- Each copied column goes into a column of the table. With a header, columns match by name; without one, they go in order, left to right. When you copied fewer columns than the grid shows, the columns the database fills in itself (such as an auto-increment `id`) are skipped first.
- A copied column that lines up with a column the database fills in starts at **Skip**, with a note. Choose the column in its list if you really want to set it.
- Columns you don't fill get their default value.
- The preview shows the first 5 rows. Values that don't fit their column (text in a number column, for example) are marked, and those rows are listed and skipped: **Add 23 rows** adds the rest. Rows with fewer cells than the others are counted, and their missing cells get the column default.
- Press <kbd>Enter</kbd> or click **Add N rows**. The rows are staged as new rows, one change you can undo, and the review shows each `INSERT`.

You can paste up to 10,000 rows at a time. For more, [import a file](./import-export-backup.md#import-a-csv-file) instead. <kbd>⌘V</kbd> and <kbd>Ctrl+V</kbd> still paste over the cells at the selection.

### When a table can't be edited

{brand} needs a way to find each row again, so it only edits tables with a primary key or a unique key whose columns can't be NULL. A table without one opens read-only, with a banner that says why. Views are read-only too, and so is every table on a connection whose safe mode is **Read-only**.

## Foreign keys

### Follow a foreign key

A cell that holds a foreign key has an arrow, **Open referenced row**. Click it to open the referenced table in a new tab, filtered to the row it points to. On MySQL and MariaDB this works for keys that point into another database too.

### Pick a value

Editing a foreign-key cell (<kbd>Enter</kbd>, <kbd>F2</kbd> or typing) opens a picker instead of a plain text box. It searches the table the key points to:

<DocsScreenshot name="fk-picker" alt="The foreign-key picker open on a customer_id cell of orders: mar typed, a list of customers named Margaret with their ids, and the footer customers · shown by full_name with Shown by" caption="The foreign-key picker" light-only />

- Type a key value, or part of the row's name. A moment after you stop typing, the list shows up to 50 matching rows: the row whose key is exactly what you typed first, then the rows whose name contains it.
- <kbd>↑</kbd> and <kbd>↓</kbd> move through the list, <kbd>Enter</kbd> picks the highlighted row, <kbd>Tab</kbd> and <kbd>⇧Tab</kbd> pick it and move to the next or previous cell, and <kbd>Esc</kbd> cancels. With nothing highlighted, <kbd>Enter</kbd> takes what you typed, checked like any other edit.
- **NULL** ends the list when the key can be empty. It is never picked unless you move to it.
- A pick fills every column of the key, for keys with several columns too, and is one change: one undo puts it back. Like any edit, it's staged, and the review shows the exact `UPDATE`.

The footer names the table and the column the rows are shown by, for example "customers · shown by full_name". {brand} chooses a name-like text column; **Shown by** picks another one, or **Keys only**, and {brand} remembers the choice for that table. If the search fails or takes too long, the picker says so, and you can still type a key.

In the row detail panel, a foreign-key field has a **Pick…** button that opens the same picker. Searching only reads the other table, through the same safety checks as browsing, and every search appears in the [console log](./history.md#the-console-log).

### Rows that reference a row

Right-click a row (or several) and open **Referenced by** to see every foreign key that points at this table, such as "orders · customer_id". Choose one to open that table in a new tab, filtered to the rows that point at the selected rows. It works for up to 1,000 selected rows; it isn't available for new rows that aren't committed yet, or when the referenced columns are empty. The command **Show rows that reference this row** in the command palette offers the same choices.

With one row selected, the row detail panel lists the same keys under **Referenced by**, each with **Open** and **Count**. Counting can be slow on big tables, so it runs only when you click it, and you can cancel it.

## Row details

Press <kbd>Space</kbd> in the grid to open the row detail panel, or <kbd>⇧⌘D</kbd> on macOS and <kbd>Ctrl+Shift+D</kbd> on Windows and Linux to show or hide it. It shows the active row as a form, one field per column, with its type and a NULL box.

<DocsScreenshot name="row-detail" alt="The row detail panel beside the customers table: fields for phone, country_code with Pick…, is_active as a switch, loyalty_points, preferences as formatted JSON, and Referenced by with Count and Open for each foreign key, addresses counted at 2 rows" caption="Row detail" light-only />

- Long text gets a multi-line editor, JSON is formatted and checked as you type, and true or false is a switch.
- Binary values show their size and the first bytes in hex. **Save to file…** saves the whole value.
- A very large value shows its start; **Load full value** loads the rest.
- On a table you can edit, changes in the panel are staged like any other edit. **DEFAULT** next to a field sets it to the column's default.
- With several rows selected, the panel edits them all together. See [Edit several rows](#edit-several-rows).
- Foreign-key fields have **Pick…**, and the panel lists the rows that reference this row. See [Foreign keys](#foreign-keys).

## Copy

Select cells and press <kbd>⌘C</kbd> on macOS or <kbd>Ctrl+C</kbd> on Windows and Linux to copy them as tab-separated text. Right-click for **Copy with headers**, or **Copy as** CSV, CSV with headers, JSON, Markdown or SQL INSERT statements.

## How values look

{brand} shows values as the database stores them, without rounding or converting them:

- **NULL** looks different from an empty string, so you can always tell them apart. Change what it shows with **NULL text** in [Settings → Data grid](../guide/settings.md#data-grid).
- **Big integers and decimals** are exact, to the last digit.
- **Dates and times** appear as stored. {brand} never shifts them into your time zone.
- **JSON, arrays, binary data** and very large values are shown safely, with a short preview in the cell and the full value in the row detail panel.

## Query results

Results in the [SQL editor](./sql-editor.md#results) use the same grid.

- **Sort and filter locally.** Click a header to sort, or type in **Filter rows** to show only matching rows. Both work once every row has arrived.
- **Edit results.** A result is editable when it comes from a single table and includes that table's key columns, for example `SELECT * FROM orders WHERE status = 'open'`. Renamed columns (`SELECT name AS n`) still count. Editing works as it does in a table: the result's bar has **Add row**, **Delete selected rows**, and once you've changed something **Review and commit** and **Discard _N_ changes**, which asks first. <kbd>⌘S</kbd> or <kbd>Ctrl+S</kbd> commits when there are changes waiting, and saves the query otherwise.
- **Edit several rows and paste as new rows** work in an editable result as in a table: select rows and use the row detail panel, or press <kbd>⇧⌘V</kbd> or <kbd>Ctrl+Shift+V</kbd>. Both are in the result's right-click menu.
- **When a result can't be edited**, the bar says why: its columns come from more than one table, its key columns are missing, some columns are computed, or the connection is read-only. While rows are still arriving it says the result is editable when complete.

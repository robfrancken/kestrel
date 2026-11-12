# SQL files

A query tab can edit a `.sql` file on disk instead of a saved query, so you can keep queries next to your project's code, in version control, and edit them in {brand} or in another editor. Running a file's SQL works as in any [query tab](./sql-editor.md), on the tab's connection.

## Open a file

Press <kbd>⌘O</kbd> on macOS or <kbd>Ctrl+O</kbd> on Windows and Linux, or choose **File → Open SQL file…**; you can pick several files at once. Each file opens in a tab named after it, on the connection that's open. A file that's already open in this connection comes to the front instead, and an empty new query tab is replaced. When two tabs have files of the same name, the tab adds the folder ("orders.sql — reports").

<DocsScreenshot name="sql-file" alt="Two file tabs, customers.sql and orders.sql, on local.sqlite. orders.sql has a dot for unsaved changes, the bar under the toolbar shows /mock/project/queries/orders.sql and UTF-8 · CRLF, and its query has run with 50 rows in the results" caption="A query tab editing a SQL file" />

The bar under the toolbar shows the file's path, and its encoding and line endings, such as "UTF-8 · LF". Hover over the tab to see the full path, with your home folder as `~`.

**Open recent SQL file…** lists the last 20 files you opened or saved, newest first. Type to filter them, or choose **Forget recent files** to empty the list. A file that's gone is removed from the list when you pick it, and {brand} says so.

| Action                      | macOS          | Windows and Linux       | Also in            |
| --------------------------- | -------------- | ----------------------- | ------------------ |
| Open SQL file…              | <kbd>⌘O</kbd>  | <kbd>Ctrl+O</kbd>       | File menu          |
| Open recent SQL file…       |                |                         | File menu          |
| Save the file               | <kbd>⌘S</kbd>  | <kbd>Ctrl+S</kbd>       | File menu          |
| Save as file…               | <kbd>⇧⌘S</kbd> | <kbd>Ctrl+Shift+S</kbd> | File menu          |
| Reveal in folder            |                |                         | File and tab menus |
| Copy file path, Revert file |                |                         | File and tab menus |

**Revert file** throws your changes away and loads the file from disk again, after asking.

### Which files {brand} may open

{brand} reads and writes only the `.sql` files you chose: in **Open SQL file…** or **Save as file…**, or by opening a file with {brand} from your system, such as a double-click. It remembers each choice for 90 days from when you last opened or saved the file, also after a restart, so recent files and restored tabs open as usual. **Forget recent files** ends the choice for every file that no tab has open.

A file it no longer may open, such as a recent file you haven't used for 90 days, says **{brand} only opens files you chose. Open it again with File → Open…**. Choosing it again in **Open SQL file…** opens it. When you choose a link, {brand} keeps the file it leads to then, so changing the link later doesn't change what it may open. Only `.sql` files are ever kept.

## Save

- <kbd>⌘S</kbd> or <kbd>Ctrl+S</kbd> writes the file. In a new query tab it still saves a [saved query](./history.md#saved-queries); use **Save as file…** to save the tab as a file instead. The tab then edits that file; a saved query it came from stays as it was. When the file you choose already exists, {brand} asks before replacing it.
- **Unsaved changes** put a dot on the tab in place of its close button.
- New files are UTF-8, with LF line endings on macOS and Linux and CRLF on Windows.
- The open and save dialogs start in the folder of the tab's file, else the last folder you used for SQL files in the active Project, the Project's folder, or the last folder you used.

## Unsaved changes

**Quitting never asks.** Unsaved changes are kept with the tab and come back, still unsaved, when you start {brand} again, even after a crash. They come back even when **Restore tabs on startup** is off in [Settings → General](../guide/settings.md#general): then only the files with unsaved changes come back, and a message offers to open their connection.

Closing a tab with unsaved changes asks **Save changes to orders.sql?**, with **Save**, **Don't save** or **Cancel**. After **Don't save**, **Reopen closed tab** brings the changes back.

## Changes made in another editor

{brand} checks the file when you switch to its tab, when you come back to the window, and when you save, and never overwrites a change without asking:

- **A tab without unsaved changes** reloads the file and says so; <kbd>⌘Z</kbd> or <kbd>Ctrl+Z</kbd> brings your previous text back.
- **A tab with unsaved changes** keeps your text, and a bar says the file changed on disk, with **Reload from disk** (take the file's version) or **Keep mine, overwrite on save** (your next save replaces the version on disk).
- **A save that finds a newer version on disk** writes nothing, and the bar offers **Overwrite the file on disk**, **Reload from disk** or **Cancel save**.
- **A file that's gone** (deleted or moved) leaves the tab with your text, unsaved, and the bar offers **Save**, **Save as file…** or **Close tab**.

<DocsScreenshot name="sql-file-changed" alt="The orders.sql tab with unsaved changes and a bar reading orders.sql changed on disk, with Reload from disk and Keep mine, overwrite on save" caption="A SQL file that changed on disk" light-only />

## Encodings and limits

- {brand} reads UTF-8 (with or without a byte order mark) and UTF-16, and saves the file the way it found it, byte for byte. Mixed line endings are saved as the most common one. Other encodings and binary files can't be opened.
- Files up to 5 MB open in the editor. For larger ones, such as a dump, use [**File → Run SQL file…**](./import-export-backup.md#run-a-sql-file), which reads the file as it runs.
- {brand}'s own folders (its data, its temporary files and the app itself) can't be opened or saved to.
- A save replaces the file in one step, so a crash leaves the old file or the new one, never half of each. A symbolic link stays a link and the file it points to is written, but a hard link becomes a separate file.

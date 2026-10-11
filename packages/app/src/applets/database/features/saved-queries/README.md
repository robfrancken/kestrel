# saved-queries

Saved queries (WP 2.3 item 8, SQL-8): a right panel with a folder tree, and the "Save query" dialog the query
feature opens. Everything is stored by the core (`savedQueries.*`); Open Anything (WP 2.1) finds saved queries
through `savedQueries.list`, so nothing here is imported by it.

- **Panel `savedQueries`:** search (name or SQL, case-insensitive; matching queries keep their folders), a folder
  tree rendered as a flat virtualized list (`useVirtualList`, 28 px rows, role `tree`), and per row: open, move,
  rename, delete. New folders are created at the top level.
- **Drag and drop:** drop a query or folder on a folder to move it inside (last), on a query to put it just before
  that query, or on empty space to move it to the top level. A query move renumbers its new siblings in one
  `savedQueries.move` call; a folder move is one `savedQueries.saveFolder`. Both change the tree at once and put it
  back, with an error toast, if the core rejects them. A folder can't move into itself or its own subfolder.
- **Keyboard:** Tab to a row; Enter opens a query or toggles a folder, ←/→ collapse and expand, F2 renames,
  Delete deletes (after confirmation), and "Move to folder" (queries and folders) shows a focused folder select.
- **Delete a folder:** its queries and subfolders move to the folder above (the core does this).

## Commands

| Command                   | Args                                                                   | What it does                                                                                                                                                                                                                                       |
| ------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `savedQueries.show`       | —                                                                      | Opens the panel                                                                                                                                                                                                                                    |
| `savedQueries.saveDialog` | `{ sql: string; connectionId: string \| null; savedQueryId?: string }` | Asks for name, folder and scope (all connections, or `connectionId` only) and saves through `savedQueries.save`. With `savedQueryId` it updates that query, prefilled. Resolves to the `SavedQuery`, or `null` when cancelled. Not in the palette. |

For the query feature: `query.save` runs `savedQueries.saveDialog` when it exists. "Save" on a tab opened from a saved
query passes its `savedQueryId`; "Save as…" leaves it out.

## Commands it calls

| Action | Command                                                         |
| ------ | --------------------------------------------------------------- |
| Open   | `query.openSaved { savedQueryId }` (hidden when not registered) |

## Uses

`savedQueries.list`, `save`, `delete`, `saveFolder`, `deleteFolder`, `move`; the `dialogs`, `toasts` and `panels`
services; the shell's connections store for scope labels. The panel and the dialog share one library per window, so a
save shows up in an open panel.

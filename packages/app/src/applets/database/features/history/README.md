# history

Searchable query history (WP 2.3 item 7, SQL-7): a right panel over the core's `history.search`.

- **Search** is full-text in the core (`history.search { text }`). Typing is debounced (100 ms); a newer search aborts
  the previous request and its late answer is discarded.
- **Filters:** connection and status go to the core; the date range (any time, today, last 7 or 30 days) is applied
  here, because `HistoryQuery` has no date bound: paging stops at the first entry older than the cutoff.
- **Infinite scroll:** the list is virtualized (`useVirtualList`, fixed 60 px rows) and loads the next page near its
  end, or with "Load more" from the keyboard. The cursor is `before`, an `executedAt` that the core compares strictly,
  so the next page is asked for from 1 ms after the last entry, widened by the entries already shown at that
  timestamp, and duplicates are dropped by id. Nothing is skipped unless more than 500 entries share one timestamp.
- **New statements** appear while the panel is open: a `console.entry` from anything but the app's introspection refreshes the list (debounced 500 ms) when it is scrolled to the top.
- **Per entry:** open in a new tab, insert at cursor, copy SQL, delete (`history.delete`).
- **Clear** the active connection's history or everything (`history.clear`), after a confirmation.

## Commands

| Command        | Shortcut           | What it does            |
| -------------- | ------------------ | ----------------------- |
| `history.show` | ⇧⌘H / Ctrl+Shift+H | Opens the history panel |

## Commands it calls

Each action is hidden when its command isn't registered.

| Action           | Command                                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------- |
| Open in new tab  | `query.openHistoryEntry { historyId }`                                                       |
| Insert at cursor | `query.insertText { text }` when the query feature registers it, else `query.newTab { sql }` |

## Uses

`history.search`, `history.delete`, `history.clear`; the `dialogs`, `toasts`, `panels` and `platform.clipboard`
services; the shell's connections store for the connection filter.

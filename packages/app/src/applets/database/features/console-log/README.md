# console-log

The console log (WP 2.3 item 9, SQL-12): a bottom panel listing every statement the core sends to the database for
the active connection, from `console.entry` events (spec 02 §2.13, §5.20), newest last.

- The feature subscribes in `setup`, so statements sent while the panel is closed are there when it opens.
- The store (`stores/console.ts`) keeps the last **5,000** entries per window across all connections, oldest dropped
  first. Entries are applied once per animation frame: each port message is a task of its own, so a SQL file's
  statements arrive one per task, and applying each on its own redrew the open panel once per statement (ROB-137).
  A hidden window draws no frames, so its entries wait for the next one. The list is a `shallowRef` that is
  replaced, never mutated.
- Each row shows time, origin, status, duration, rows, the SQL on one line and any error, with "Copy SQL".
- Filters: origin (`editor`, `grid`, `structure`, `import`, `sqlFile`, `restore`, `app`, and `startup` for a
  connection's startup SQL, run on every new session: database 1.x §7.1) and status.
- "Clear console" clears the active connection's entries in this window. Nothing is stored by the core.
- The list is virtualized (`useVirtualList`, 24 px rows) and follows new entries while scrolled to the bottom.

## Commands

| Command             | Shortcut           | What it does                     |
| ------------------- | ------------------ | -------------------------------- |
| `consoleLog.toggle` | ⇧⌘L / Ctrl+Shift+L | Shows or hides the console panel |

## Uses

The `console.entry` event; the `panels`, `toasts` and `platform.clipboard` services; the `connection.id` context key.

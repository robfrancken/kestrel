# snippets

Snippets (WP 5.13, SNIP-1, SNIP-2): reusable SQL with CodeMirror tab stops, for every connection or for one. The
library is the setting `snippets.library` (contract: `packages/contracts/src/snippets.ts`), so it needs no store of its
own and sync carries it; each change writes the whole list, and `settings.changed` keeps every window current.

- **Panel `snippets`:** a search (name, prefix or description), then the snippets for the active connection under
  "This connection" and those for every connection under "All connections" (ungrouped without a connection),
  virtualized. Each row shows the name, the prefix in a keycap-style chip and the description; text from the
  library or a file shows control and bidi characters as escapes (`visibleControls`). Actions: Insert, Edit,
  Delete; the toolbar has New snippet, Import… and Export….
- **Keyboard:** `snippets.show` opens the panel and focuses the search; ↓ moves into the list, ↓/↑ between rows,
  Enter inserts, F2 edits, Delete asks to delete, and Escape gives the focus back to where `snippets.show` found it.
- **Dialog:** name, prefix (optional: without one, only the panel inserts it), scope, description and body, checked
  against the contract's limits and the one-prefix-per-scope rule. ⌘↩ (Ctrl+Enter) saves.
- **Import and export:** JSON snippet files through `snippets.readFile` and `snippets.writeFile`, at a path picked in
  main's open or save dialog (`grant: true`; a prompt in the browser). Import asks which scope to add to and skips a
  prefix taken there; the toast counts both. Export writes the snippets the panel lists, without ids or
  connections. A file's text is untrusted: the core validates every entry, and nothing in it runs.

## Commands

| Command         | Args | What it does                                |
| --------------- | ---- | ------------------------------------------- |
| `snippets.show` | —    | Opens the panel and focuses its search      |
| `snippets.new`  | —    | Opens the panel with the new-snippet dialog |

## Commands it calls

| Action | Command                                                                                  |
| ------ | ---------------------------------------------------------------------------------------- |
| Insert | `query.insertSnippet { body }` (Insert is disabled when the query feature isn't present) |

The query feature reads `snippets.library` itself for its editor's completion (`query/composables/snippets.ts`).

## Uses

`settings.get` and `settings.set` (through the settings store), `snippets.readFile`, `snippets.writeFile`; the
`dialogs`, `toasts`, `panels` and `platform` services; the shell's connections store for the scope label.

# open-anything

Open Anything (WP 2.1 items 8 and 9, spec NAV-2): Mod+P opens a palette that finds objects, saved queries,
connections and recently opened objects, and runs the chosen item's default action. Typing `>` hands over to the
shell's command palette.

## Commands

| Command             | Args                 | Shortcut    |
| ------------------- | -------------------- | ----------- |
| `openAnything.show` | `{ query?: string }` | ⌘P / Ctrl+P |

## Sources

| Group         | Where from                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| Recent        | `uiState` `openAnything.recent:<connectionId>` (20, newest first); shown first while the query is empty |
| Objects       | `schema.search` on the active connection, with its match highlights                                     |
| Saved queries | `savedQueries.list` (cached; refreshed in the background on each open), global or for this connection   |
| Connections   | the shell's connections store                                                                           |

Search is debounced to 100 ms; a newer query aborts the request in flight, and a response that arrives late is
dropped, so stale results never replace fresh ones (`createLatestSearch`).

An object counts as recent when it opens from the palette, or when a tab whose payload names it (`payload.ref`, an
`ObjectRef`) becomes active, whichever feature opened it.

## Default actions

| Item                             | Enter                                                                  | Mod+Enter                               |
| -------------------------------- | ---------------------------------------------------------------------- | --------------------------------------- |
| Table, view                      | `tableBrowser.open { ref }`; without it, `explorer.showDdl { ref }`    | `tableBrowser.open` with `newTab: true` |
| Routine, trigger, sequence, type | `explorer.showDdl { ref }`                                             | the same                                |
| Saved query                      | `query.openSaved { savedQueryId }`; without it, `query.newTab { sql }` | the same                                |
| Connection                       | `connections.open { connectionId, newWindow: false }`                  | `newWindow: true`                       |

Enter waits until the objects shown are the ones `schema.search` found for the current text, so pressing it right
after typing never runs a row left over from earlier text.

Until `connections.open` exists (WP 1.11), a connection opens in this window the way the shell README describes,
and the core's host-key and password prompts for it are answered through the shell's dialogs.

## Typing before the palette appears

The palette's component loads with the first Mod+P. Until its input has focus, `composables/typeahead.ts` holds the
keys: plain keys and Backspace edit the text, Enter waits for the results, Escape closes the palette, and shortcuts
with Ctrl, Cmd or Alt pass through.

## Where the palette lives

The shell has no overlay slot a feature can use while no connection is open, so the palette renders its own host
next to the app, in the app's context (`composables/host.ts`, as the settings feature does). A shell overlay hook
would replace it.

## Running it

```bash
pnpm vitest run --project app src/applets/database/features/open-anything
pnpm exec playwright test -c playwright.config.ts --project=browser open-anything.spec
```

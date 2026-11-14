# Server activity (`server-activity`, WP 5.10)

What runs on the connection's server right now, and stopping what shouldn't: one **Server activity** tab per connection, offered only when the driver lists sessions (`connection.capabilities.features` has `processList`; SQLite has none).

## Views

- **Sessions:** the blocking chains as a virtualised treegrid (`components/SessionTree.vue`, `composables/tree.ts`), with the selected session's statement, facts and actions beside it (`components/SessionDetail.vue`). Filters: hide idle (on by default, so `activity.list` asks without idle sessions), hide background (on), hide {brand}'s own sessions; a search over id, user, database, application, client and statement. A busy or in-transaction session's duration turns `warning` from 2 s and `danger` from 5 s, and says "long-running" in words. A line names the privilege the account lacks when the server limits the list (`ServerStatus.limitedBy`), another says when the list was cut.
- **Locks:** the server's locks, "Only waiting", a lock's session selects it, its table runs `explorer.reveal`.
- **Server:** the status summary (version, uptime, connections and headroom, replication, SSL, features) and the variables or status counters, searchable.

## Refresh

`composables/poller.ts`: never two requests in flight (the next one `interval` after the last finished; a refresh asked for meanwhile joins it), off by default (off, 2 s, 5 s, 10 s, kept in the tab's payload), paused while the tab, its applet or the window is hidden, stopped by a failure until Retry. Only the view on screen loads; variables load when the Server view opens and on a manual refresh.

## Actions

`composables/actions.ts`, from the detail pane, the row's context menu, the grid's keys and the palette: copy the statement, open it in a query tab (`query.newTab { connectionId, sql, database }`), explain it (`explain.running`, then `query.newTab { …, plan }`), cancel its query or end the session (`activity.kill`, confirmed through the safety feature's `executionConfirm` with origin `admin`, which names the session and asks for the typed name before ending one on production). `whyNot` says why an action can't run: no statement, a cut one, the connection's own session, a read-only connection, a driver without the feature.

Other sessions' text (statement, user, application, client, wait) is someone else's: text only, never markup, with bidi and control characters shown as escapes (`#app/shared/controls`).

## Keyboard

| Where    | Key                                        | Does                                                                      |
| -------- | ------------------------------------------ | ------------------------------------------------------------------------- |
| Tab      | ⌘R / Ctrl+R, F5 (`serverActivity.refresh`) | Refresh the view on screen                                                |
| Treegrid | ↑ ↓, Page Up/Down, Home, End               | Move; the details follow                                                  |
| Treegrid | → / ←                                      | Expand or go to the first blocked session / collapse or go to the blocker |
| Treegrid | Enter                                      | Move focus into the details (Escape comes back)                           |
| Treegrid | ⌘C / Ctrl+C                                | Copy the statement                                                        |
| Treegrid | ⌘↩ / Ctrl+Enter                            | Open it in a query tab                                                    |
| Treegrid | ⌘. / Ctrl+.                                | Cancel its query                                                          |
| Treegrid | ⌘⌫ / Ctrl+Backspace                        | End the session                                                           |
| Treegrid | Shift+F10, Menu                            | The row's context menu                                                    |

## Commands

`serverActivity.open { connectionId? }` (palette, Connection menu, the connection's context menu), `serverActivity.refresh` (and `refreshF5`), and the selected session's `serverActivity.copyQuery`, `.openInQueryTab`, `.explain`, `.cancelQuery`, `.endSession`.

The hand-off `database.openServerActivity` (server observability, contract 2.64.0) is how {applet.monitor} opens it from a database service on a server: on the connection the link names, else the one linked to the envelope's Project environment, else the Project overview there. It opens the tab and nothing else.

## Tests

`pnpm test:unit packages/app/src/applets/database/features/server-activity`; browser specs `packages/app/test/browser/server-activity.spec.ts` and `a11y/keyboard-server-activity.spec.ts`; the e2e spec `e2e/specs/server-activity.spec.ts` runs in the daily dev run.

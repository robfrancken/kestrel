# query

The SQL workspace (WP 2.3a): query tabs with drafts that survive reloads and core restarts, running statements with
streamed per-statement results, messages, sessions and transactions, explain and format.

## Commands

| Command           | Args                                   | Shortcut |
| ----------------- | -------------------------------------- | -------- |
| `query.newTab`    | `{ sql?, connectionId?, run? }`        | Mod+T    |
| `query.renameTab` | `{ tabId?, title? }` (prompts without) | —        |

## Layout

| Path                            | What                                                               |
| ------------------------------- | ------------------------------------------------------------------ |
| `stores/query-tabs.ts`          | The window's tab controllers, keyed by tab id                      |
| `composables/tab-controller.ts` | One tab: text, cursor, selection, session; outlives its component  |
| `composables/drafts.ts`         | Autosave through `drafts.save` within 1 s, retried until it lands  |
| `composables/session.ts`        | The tab's session (`tab:<id>`): database, schema, transaction      |
| `components/QueryTab.vue`       | Read-only banner, toolbar, editor and results in a persisted split |

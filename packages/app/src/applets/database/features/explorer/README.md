# explorer

The schema sidebar of the database applet (WP 2.1, spec NAV-1, NAV-3, NAV-4, NAV-5), the connected database's narrow
left list since the UI design pass (UI-4a, board NebTable): the connection header, the database switcher, the schema
filter, what is open, the object tree, New query, object context menus and the read-only DDL viewer.

## What it shows

- **Connection header:** "← Databases" (shows the start page's list; the connection stays open and opening it again
  comes straight back), name and server version. The environment shows in the title bar and the status bar only.
- The connection's open tabs are in the tab strip, not listed here again (calm-UI pass, 2026-12-29).
- **New query** at the foot, when `query.newTab` exists.
- **Database switcher** (`explorer.switchDatabase`, Mod+Shift+O) where `capabilities.multipleDatabases`: a `CommonCommand`
  popover over `schema.databases`. Switching stores `ConnectionTabs.database` (new query tabs start there, and it
  survives a reload), configures the `browse` session (`sessions.configure`) and reloads the tree. Existing tabs keep
  their own database.
- **Schema filter** where `capabilities.schemas`: system schemas are hidden until chosen; the choice is kept in
  `uiState` under `explorer.schemas:<connectionId>:<database>`.
- **Object tree:** the visible schemas (engines with schemas), the databases (several databases, no schemas) or the
  kind groups directly (one database). Groups follow `capabilities.objectKinds`, with counts and icons; partitions
  sit under their parent table. The first kind (tables) is open by default; the others start closed and, while all
  are, show as one row of counts ("2 views · 4 functions") that opens them all. Each scope loads lazily through `schema.objects`. WAI-ARIA `tree`: arrows,
  Home/End, Enter, type-ahead, Shift+F10 or the context-menu key for the menu.
- **Filter box** ("Find a table"): instant, case-insensitive substring filtering of loaded names, with highlights; in scopes over
  5,000 objects it also asks `schema.search` (debounced 100 ms, stale requests aborted).
- **Default action** (Enter, double-click): `tableBrowser.open` for tables, views and materialized views when that
  command exists, otherwise the DDL viewer; the DDL viewer for routines, triggers, sequences and types.

Engine differences come only from `DriverCapabilities`, never engine ids.

## Commands

| Command                                                                      | Args                                                   | Shortcut           |
| ---------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------ |
| `explorer.switchDatabase`                                                    | —                                                      | ⇧⌘O / Ctrl+Shift+O |
| `explorer.refresh`                                                           | `{ connectionId? }` (also `database?`, `schema?`)      | —                  |
| `explorer.reveal`                                                            | `{ ref: ObjectRef }`: opens the path and selects it    | —                  |
| `explorer.showDdl`                                                           | `{ ref: ObjectRef }`: opens (or reuses) a `ddl` tab    | —                  |
| `explorer.copyName`, `explorer.copyQualifiedName`, `explorer.copyQuotedName` | `{ ref: ObjectRef }` (quoting from `@suite/sql-tools`) | —                  |

## Object context menu

The menu shows every feature's `objectContext` contributions, sorted by `group`, then `order`, with separators
between groups. A contribution whose command isn't registered, isn't active in this applet or whose `when` says no is
left out. The menu context's `target` is `{ ref, connectionId }`; a schema or database row passes a ref of kind
`schema` or `database`. Mod+click, Shift+click and Shift+arrows select several objects; the menu opened on one of
them adds `refs` (every selected object, in tree order) and shows only the contributions marked `multiple: true`. The explorer's own groups:

| Group          | Items                                     |
| -------------- | ----------------------------------------- |
| `2-definition` | Show DDL (objects with DDL)               |
| `8-copy`       | Copy name, qualified name, quoted name    |
| `9-explorer`   | Refresh (the row's scope), Reveal in tree |

Contribute with `{ menu: 'objectContext', command: 'yourFeature.action', group, order, args: (ctx) => ({ ref:
ctx.target?.ref }) }`.

## Tab type `ddl`

Payload `{ ref: ObjectRef }`. A read-only `SqlEditor` with `schema.ddl`; Copy, "Open in new query tab"
(`query.newTab { sql, connectionId }`, shown once that command exists) and Refresh.

## Refresh and invalidation

`explorer.refresh` calls `schema.refresh`. The tree listens to `schema.invalidated` and reloads only what the event
names: one schema (or the scope of its `ref`), one database, or everything for the connection. Scopes that were never
opened stay unloaded; open state is kept.

## Performance

Object lists live in `shallowRef`s and are frozen; the visible rows are one flat array rebuilt from them (linear in
the loaded objects; sorting is cached per loaded list), fed to `@tanstack/vue-virtual` with fixed row heights. Rows
are plain components without watchers. On the `huge` scenario (10,000 tables) in Chromium: load about 40 ms, no long
task while scrolling the whole schema, filter about 10 ms (`test/browser/explorer.spec.ts`).

## Running it

```bash
pnpm vitest run --project app src/applets/database/features/explorer
pnpm exec playwright test -c playwright.config.ts --project=browser explorer.spec
pnpm dev:web   # then open ?scenario=huge, press Mod+P and open prod-eu
```

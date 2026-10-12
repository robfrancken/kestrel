# structure

The structure editor (WP 2.4; STRUCT-1…5, SAFE-5): view and change table structure through forms instead of
hand-written DDL. Every change is previewed as the exact SQL the core will run, with the engine's warnings, before it
runs. It also creates tables; drops, truncates and renames objects, schemas and databases; and opens view and
routine definitions in a query tab for editing.

All SQL comes from the core (`structure.preview` / `structure.apply`). The one exception is "Edit definition", which
only rearranges the text of `schema.ddl` (`composables/definition.ts`).

## Commands

| Id                         | Args                                                   | What it does                                                                                    |
| -------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `structure.open`           | `{ ref: ObjectRef }`                                   | Opens (or focuses) the `structure` tab of a table, view or materialized view                    |
| `structure.createTable`    | `{ database: string \| null; schema: string \| null }` | Opens the editor in create mode                                                                 |
| `structure.drop`           | `{ ref: ObjectRef }`                                   | Drop dialog for any object, schema or database (`dropObject`); "cascade" on Postgres            |
| `structure.truncate`       | `{ ref: ObjectRef }`                                   | Truncate dialog; "restart identity" and "cascade" on Postgres                                   |
| `structure.rename`         | `{ ref: ObjectRef }`                                   | Rename dialog; an open structure tab follows the new name                                       |
| `structure.createSchema`   | `{ database?: string \| null }`                        | Create-schema dialog (engines with `capabilities.schemas`)                                      |
| `structure.createDatabase` | `{ database?: string \| null }`                        | Create-database dialog with encoding/collation (Postgres) or charset/collate (MySQL, MariaDB)   |
| `structure.editDefinition` | `{ ref: ObjectRef }`                                   | `query.newTab { sql, connectionId }` with the definition; shown only once `query.newTab` exists |

Run from the palette without arguments, the ref-taking commands act on the active structure tab's object, or ask for
an object name (found with `schema.search`); `createTable`, `createSchema` and `createDatabase` use the active
connection's current database and schema.

## Menus

- `objectContext`: Open structure, Edit definition (views, materialized views, functions, procedures, triggers),
  "Create table…" (schema and database nodes), "Create schema…" (database nodes, engines with schemas), "Create database…" (database nodes, engines with several
  databases), Rename,
  Truncate (tables), Drop. Items whose command isn't registered are hidden.
- `tableToolbar`: "Structure" (`structure.open`).
- `app.connection`: "Create database…" and "Create schema…", for the active connection.

## The structure tab

Tab type `structure`; payload `{ mode: 'edit'; ref }` or `{ mode: 'create'; connectionId; database; schema }`.
Sections: Columns, Indexes, Foreign keys, Constraints (checks and unique constraints), Triggers, DDL (read-only
`SqlEditor`) and Info (`TableStructure.info` and the comment). Views and materialized views show Columns, DDL and Info,
read-only; generated columns are read-only. The tab reloads when `schema.invalidated` names its table; if edits are
staged at that moment they stay, with a notice, until the user discards them.

### Editing model

- `composables/diff.ts` builds a draft from `schema.table` and computes the exact `TableChange[]` between the two on
  every edit. Unchanged forms (including whitespace-only edits and a type picked again with the same parameters)
  produce nothing. Indexes, foreign keys, checks and unique constraints can't be altered in place: a changed one is
  dropped and added again.
- `stores/staged.ts` keeps one editor per tab. Each change carries the id of the edit that produced it, so undo resets
  just that (a column's rename, its definition, its drop, one index…); "Discard all" resets everything. Closing a tab
  with staged changes asks first.
- Pending rows are tinted and carry a word ("Added", "Changed", "Dropped"), so colour is never the only signal.
- The type picker lists `schema.types` (built-in and user-defined) with length, precision or precision-and-scale
  inputs. Defaults are none, NULL, a literal or an expression (`DefaultValue`). The key toggle edits the primary key.
- Column positions: new columns can be moved (drag, or the arrow buttons) where `capabilities.columnReorder` is true;
  the change carries `addColumn.after`. The frozen `TableChange` has no way to move an existing column.

### Review and apply

`ReviewDialog.vue` calls `structure.preview` and shows the statements, the warnings and whether they run in one
transaction. Apply sends `structure.apply` with the preview's `confirmation.token` (review counts as confirmation,
spec 02 §5.13); when `requireTypedName` is true, `executionConfirm` runs first with that confirmation. An operation that
changed after its preview is never applied (`composables/apply.ts` compares them). A failure says how many statements
stayed applied (`data.executedStatements`): "Applied 2 of 5 statements before this error"; when any ran, the structure
reloads and the staged changes are dropped.

### Create table

The same editor in create mode: name, columns, primary key, indexes, foreign keys, checks, unique constraints, comment
and the engine's table options (MySQL/MariaDB engine, charset, collate; SQLite STRICT and WITHOUT ROWID). After apply
the tab becomes the new table's structure tab.

## Edit definition

Postgres views and routines become `CREATE OR REPLACE`; MySQL/MariaDB routines and triggers get
`DROP … IF EXISTS` and a `DELIMITER $$` block; MySQL views become `CREATE OR REPLACE`; SQLite views and triggers get
`DROP … IF EXISTS` first. Postgres materialized views and triggers open as reported.

## How the dialogs are shown

The object dialogs open from menus and the palette, where the shell renders nothing of this feature and has no
extension point for a feature's dialog. Like the import wizard (WP 2.8), `composables/dialog-host.ts` mounts the
dialog as a small Vue app of its own with the feature context provided (`STRUCTURE_CONTEXT`); components use
`useFeature()`, which falls back to `useShell()` inside the shell's app.

## Services used

`core.schema.table`, `schema.ddl`, `schema.types`, `schema.objects`, `schema.search`, `structure.preview`,
`structure.apply`, the `schema.invalidated` event, `services.get('executionConfirm')`, `tabs`, `dialogs`, `toasts`,
the shell's connections store (active connection info).

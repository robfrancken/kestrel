# schema-diff

The Schema diff tab (WP 5.12; DIFF-1…6, SAFE-5): compare two schemas of the same engine family, pick the differences
to keep, and get the script that makes the target match the source, as SQL or a Laravel migration. Copy it, save it,
open it in a query tab, or apply it behind a review and the safety gate.

All SQL comes from the core (`diff.compare`, `diff.script`, `diff.apply`). The renderer never writes DDL: it holds the
core's `diffId`, the checked item ids and the core's script text.

## Commands

| Id                             | Args                                             | What it does                                                                                                 |
| ------------------------------ | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `schemaDiff.open`              | `{ source?: ScopeChoice; target?: ScopeChoice }` | Opens (or focuses) the target connection's Schema diff tab, pre-filled; compares nothing                     |
| `schemaDiff.compare`           | —                                                | Compares the active tab's two scopes (`Mod+Enter`)                                                           |
| `schemaDiff.swap`              | —                                                | Swaps source and target: in place on one connection, else in a tab on the other connection                   |
| `schemaDiff.apply`             | —                                                | Opens the review of the checked differences' script                                                          |
| `schemaDiff.copyScript`        | —                                                | Copies the script                                                                                            |
| `schemaDiff.saveScript`        | —                                                | Saves the script: the save dialog in the desktop app, a path prompt in the browser                           |
| `schemaDiff.openScriptInQuery` | —                                                | `query.newTab { sql, connectionId }` with the SQL script; only while `query.newTab` exists                   |
| `database.compareSchemas`      | hand-off `{ environments: [source, target] }`    | Resolves each Project environment to its one linked connection and runs `schemaDiff.open`; else the overview |

`ScopeChoice` is `{ connectionId, database, schema }`; null is the connection's default database or schema.

## Menus

- `objectContext`: "Compare schemas…" on schema and database nodes, with the node as the source.
- `connectionContext`: "Compare schemas…", with the connection as the target.

## The tab

Tab type `schemaDiff`, one per target connection; payload `{ source, target, options }` (`types.ts`). The target is the
tab's connection and is fixed; the source picker offers connections of the same engine family (MySQL and MariaDB
together) and opens a closed one without switching the active connection.

- **Tree** (`DiffTree.vue`): every difference grouped by kind, a table's parts under it, virtualised. One tab stop:
  the arrows move, Space checks a row, Shift+Space its group, Enter moves to the definitions. Destructive items start
  unchecked and say "Destructive" in words.
- **Definitions** (`DdlDiff.vue`): the focused item's DDL on each side in `SqlDiffView`, always word-wrapped.
- **Script** (`ScriptPane.vue`): rewritten 150 ms after the selection or format changes; a newer request wins.
- **Review** (`ReviewDialog.vue`): the exact statements, the destructive items by name and, where the engine commits
  each DDL statement, that a failure leaves the target partly changed. Apply goes through `executionConfirm` with
  origin `structure`; the gate's `dataLoss` reason asks for the typed name on production.
- After an apply the tab compares again. `targetChanged` and `diffExpired` show a banner with Compare again; any other
  failure shows how many statements ran.

The sessions live in `stores/diff.ts`, one per tab, disposed when the tab closes.

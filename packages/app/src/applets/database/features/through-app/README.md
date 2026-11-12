# through-app

Workflows #3 and #4 of the suite principles (§5.3): a database row or a staged change, run through the Project's
Laravel app in the code applet. The table browser and query results send them (`#app/shared/through-app`); this
feature receives them, builds the scratchpad and hands it to `code.newScratchpad`.

## Commands

| Id                           | Args                                                                         | What it does                                                                                                                                          |
| ---------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `database.inspectRowAsModel` | hand-off `{ projectId, environmentKey, payload: { table, key } }`            | A **Read-only** scratchpad that loads the row through its Eloquent model (`Model::query()->where(…)->firstOrFail()`). Not a link                      |
| `database.fixThroughApp`     | hand-off `{ projectId, environmentKey, payload: { table, where, changes } }` | A **Dry run** scratchpad that applies the change to each matching model (`forceFill`, then `save`), so mutators, events and observers run. Not a link |

- Both run only in a Project environment that is a Laravel app (`detected.laravel`) and links the table's connection,
  checked again on arrival; otherwise a toast says why and nothing opens. The code applet then holds the scratchpad to
  that environment's own safety level: on Production a dry run comes first, as for any scratchpad.
- The model class is guessed from the table name as Laravel names models (`order_items` → `\App\Models\OrderItem`),
  from its ASCII letters and digits only, and a comment says it's a guess.
- Every column name and value goes into the PHP as a string literal written the way `var_export` writes it; `where` is
  one literal passed to `whereRaw`. Comments come from the locale, one line each, never holding `?>`.

## Senders (`#app/shared/through-app`)

- **Open this row as a model**, in a row's menu: the table browser, and a query result of one table with its key. Off,
  with the reason in its label, without a Project, a Laravel app, the connection's link, or a key PHP can carry.
- **Fix this through the app**, beside Review while edits are staged: on when every staged change updates existing
  rows the same way, with values PHP can carry (no DEFAULT, no binary). The `where` names those rows by their keys,
  its values filled in by the core's inliner (`code.queries.inline`) for the connection's dialect. The staged edits
  stay staged until the user discards or commits them.
- Neither shows without the code applet's `code.newScratchpad`.

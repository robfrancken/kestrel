# clone

Masked clones (capture and snapshot design §10.2, §13 and §16.4, WP 13.19c, workflow 11, XFER-5): tables cloned
from one Project environment's database into a local one, masked by the project file's rules. The core does the work
(`snapshots.plan { action: 'clone' }`, then `snapshots.apply`): it streams the tables into a staging database of its
own, masks and checks every masked column, and only then replaces the target. This feature is the dialog that shows
the plan first.

## Commands

| Id                     | Args                                                                   | What it does                                                              |
| ---------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `database.cloneTables` | hand-off `{ projectId, payload: { fromEnv, toEnv, tables, masking } }` | Opens the clone dialog with the plan. Runs nothing on arrival. Not a link |

- Each environment resolves to the one database connection linked to it (`projects.resolve`). An environment without
  exactly one opens the Project overview there, as `database.compareSchemas` does.
- The target database starts as the target connection's own (`main` for a SQLite file), and can be changed. A new name
  plans again before Clone can run.

## The dialog

- the source (connection, environment, database) and the tables;
- the core's refusal, when it refuses: a production source, an unmasked clone from elsewhere, a target that isn't
  local, a column that can't be masked;
- a destructive alert when the target is replaced;
- the masking table (table, column, function, why), the columns to check by hand, and what masking doesn't promise;
- every step, folded: statements and the tools' argv as text, never a password, the clone's salt or its date shift.

**Clone** applies exactly the plan shown, with its confirmation token; the core asks its approval (typed when the
target is replaced) in its own box, and the work runs as a job.

## Files

| Path                         | What it holds                                        |
| ---------------------------- | ---------------------------------------------------- |
| `feature.ts`                 | The hand-off command and the dialog's overlay        |
| `composables/handoff.ts`     | The environments resolved to connections, the dialog |
| `stores/clone.ts`            | The dialog's request                                 |
| `components/CloneDialog.vue` | The dialog: the plan, then Clone                     |
| `locales/en.json`            | Its text                                             |

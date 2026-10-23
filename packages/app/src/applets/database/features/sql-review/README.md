# sql-review

The SQL review tab (deploy Phase 2 plan §3.8, DEPLOY-16, workflow 8): SQL that runs somewhere else, shown read-only
here. Today that is a deploy plan's migrations: the deploy applet hands them over with the safety classifier's flags,
and the tab says "This SQL runs on deploy, not here". It has no Run. **Copy** puts the SQL on the clipboard, and **Open
as a query** opens an unsaved query tab with it, on the environment's connection, which runs nothing until the user
runs it there (through `query.run` and its safety gate, like any statement typed in the editor).

## Commands

| Id                       | Args                                                                        | What it does                                                                                       |
| ------------------------ | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `database.openSqlReview` | hand-off `{ projectId, environmentKey, targetId, payload: { sql, flags } }` | Opens the review tab in the environment's connection; runs nothing. Not in the palette, not a link |

- `flags` are `{ statement, reason }`: the index of a statement in the SQL (the plan's statements joined with `;\n`) and
  the classifier's `SafetyReason`. A flag past the last statement is left out.
- `targetId` is used only when the environment links it (`projects.resolve`); without `targetId`, the environment's one
  linked connection. Otherwise the tab opens in the connection on screen, says no connection is linked, and Open as a
  query is off. With no connection open at all, a toast says to open one.
- It is not on the link allowlist (Q11, the catalogue's `link: false`): a link must never put SQL on screen under "This
  SQL runs on deploy". The shell checks the envelope against the catalogue's before it runs, so nothing but the SQL and
  the flags arrives. The link form is `deploy.previewMigrations`.

## The tab

Tab type `sqlReview`, in the connection's tab set; payload `{ sql, flags, context, connectionId }` (`types.ts`):

- the title, the environment ("shop · Production") and the count of statements and flagged ones;
- the banner;
- each statement in its own read-only editor (`SqlPreview`), split with the connection's dialect (`statements.ts`),
  with a badge per flag in words.

## Files

| Path                          | What it holds                                                    |
| ----------------------------- | ---------------------------------------------------------------- |
| `feature.ts`                  | The tab type and the hand-off command                            |
| `composables/open.ts`         | The hand-off: the environment's connection, its tab set, the tab |
| `composables/statements.ts`   | The SQL split into statements, each with its flags               |
| `components/SqlReviewTab.vue` | The tab                                                          |
| `locales/en.json`             | Its text                                                         |

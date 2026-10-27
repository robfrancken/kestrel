# snapshot-diff

The step diff view (capture and snapshot design §14 and §16.4, WP 13.19b, workflow 7): what one step of a review
changed in a branch site's database, read-only. The core takes a rows snapshot when a step begins and another when the
tester files a finding, and merges them into a diff (`SnapshotsApi.diff`, kept for a day); this tab reads it with
`snapshots.diff.get`. There is nothing to run.

## Commands

| Id                          | Args                                          | What it does                                                                                                  |
| --------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `database.openSnapshotDiff` | hand-off `{ targetId?, payload: { diffId } }` | Opens the diff in the `targetId` connection's tab set, else the one on screen. Not in the palette, not a link |

- review's finding (14.14b) and sites' snapshot list (13.19d) hand it over. The shell checks the envelope against the
  catalogue's first, so only an id in the snapshot id pattern arrives.
- `targetId` opens through the connections feature (its prompts and errors). With no connection at all, a toast says
  to open one.

## The tab

Tab type `snapshotDiff`, payload `{ diffId }` (`types.ts`):

- the count of changed tables, and an alert when the diff's limits (50 tables, 100 rows a table, 1 MB) or a
  snapshot's own (200 tables, 256 MB) left tables out;
- each changed table: its inserted and deleted rows under every column they have, its updated rows one changed column
  a line (the key, the column, before, after), and how many more changed rows aren't shown;
- a keyless table: how many rows were added or removed.

Values are text in the page, never HTML (`DiffCell.vue`): NULL and a secret column's `[redacted]` are muted, and a
value the core cut at 1 KiB ends in an ellipsis, with its whole size in the tooltip. A diff the core no longer keeps
(a restart, or more than a day) shows the core's error.

## Files

| Path                             | What it holds                                                 |
| -------------------------------- | ------------------------------------------------------------- |
| `feature.ts`                     | The tab type and the hand-off command                         |
| `composables/open.ts`            | The hand-off: the connection's tab set, the tab               |
| `composables/model.ts`           | The diff as the view shows it: each value's text and its kind |
| `components/SnapshotDiffTab.vue` | The tab                                                       |
| `components/RowsGrid.vue`        | Inserted or deleted rows                                      |
| `components/UpdatesGrid.vue`     | Updated rows, a changed column a line                         |
| `components/DiffCell.vue`        | One value                                                     |
| `locales/en.json`                | Its text                                                      |

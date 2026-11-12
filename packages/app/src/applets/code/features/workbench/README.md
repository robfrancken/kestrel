# workbench (the code applet)

Run-code design §6: PHP scratchpads, the editor, runs and their output. Query-lens design §3, §5 and §8 (code C8a):
the query lens, the lint, the Read-only · Dry run · Write levels and Apply. Query-lens design §4 and §6 (code C8b):
Explain, Open and Open failing SQL in the database applet, and the run history with its diffs and Markdown export. It is the code applet's only feature, so
nothing in the applet crosses a feature boundary.

## Where it shows

The shell shows the database applet's workspace (sidebar, tab strip, panels) only for the database applet; a later
applet gets its welcome view. So the workbench's welcome view, `CodeWorkbench.vue`, is the applet's whole view: the
scratchpads sidebar (sized and toggled with ⌘B like the shell's, in the applet's saved layout), its own tab strip,
the scratchpad tab, and the empty state when nothing is open. Its open tabs are kept in the window's
`applets.code.data` (`WorkspaceState`, spec 02 §2.10), which the shell persists.

Home's row for the applet (UI design pass §3, `feature.ts`) counts the window's Project's scratchpads, its own and
shared.

## Pieces

- `stores/scratchpads.ts`: the list for the window's Project (with `labs.projects` on) and the global ones; the
  editor's text per open scratchpad, saved 500 ms after the last edit and flushed before anything leaves it behind
  (closing or switching tabs, leaving the applet). Shared scratchpads (files in the Project folder) save only on Save.
- `stores/runs.ts`: runs by `runId` and each tab's current run; Apply of a reviewed Dry run, and a Write the safety
  ladder refused for want of a dry run. `storedRun()` shows a stored run as the output views show a live one.
- `stores/history.ts`: each scratchpad's stored runs as the core keeps them (`code.history.*`), a page at a time.
- `stores/targets.ts`: environments' targets, what a folder holds (`code.detect`), class names, the effective policy.
- `stores/tabs.ts`: the open tabs, each with its chosen target and level choice, and the stored runs open read-only
  (`code.openRun`; not saved with the window).
- `composables/target.ts` and `composables/levels.ts`: where a tab runs and at which level, shared by the header and
  Run. A level choice holds only for the target it was made for.
- `lens/`: the query lens, pure functions over a run's query events (shapes, duplicates, N+1 groups, slow queries, the
  summary and the gutter's data), memoised per events array; `composables/lens.ts` applies the slow threshold.
- `composables/lint.ts`: `code.lint`, 300 ms after the last edit.
- `explain/`: the connection a captured query belongs to (`choose.ts`, §4.2), where a failing statement went wrong
  (`failing-sql.ts`), and the hand-off itself (`handoff.ts`): pick the connection; for Explain, then
  `database.openSqlWithPlan` with the statement as captured (the database applet opens the connection and fills the
  values in, as for the request inspector: capture design §7, 13.20f); for Open and Open failing SQL,
  `connections.open`, the core's `code.queries.inline`, then `query.newTab` or `database.openSqlAtError`.
- `diff/`: comparing two runs (tree, queries, writes, Myers lines); `markdown/`: a stored run as Markdown, with every
  piece of the run's own text fenced or escaped (`escape.ts`), capped at 5 MB.
- `composables/history.ts`: Restore code, Copy and Save as Markdown, Delete, Clear history, Open as scratchpad, Run log.
- `components/`: the scratchpads list (Mine, Shared in the project folder, Past runs), tab strip, the scratchpad's
  header (UI design pass, UI-5: where it runs as a sentence with Change and the place dialog's radio cards, the lint
  count, "Changes to data" with its help, Run and Cancel), the PHP editor (CodeMirror with `@codemirror/lang-php` and `@codemirror/lint`, and the lens gutter, loaded
  with the first tab), the output tabs (Result tree with View as table, Dumps, Output, Queries with the lens and Open
  in the database applet, Writes with Apply), the History panel, the run diff, the run view, the connection picker
  and the target dialog.

## Commands

| Command                                                                   | Keys    | What it does                                                                         |
| ------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `code.newScratchpad`                                                      | —       | New scratchpad; also the environment hand-off ("tinker here") and a link (catalogue) |
| `code.openScratchpad`                                                     | —       | Opens a scratchpad; the hand-off for `code/scratchpad` links                         |
| `code.renameScratchpad`, `code.deleteScratchpad`, `code.saveToRepository` | —       | Act on `{ id }` or the shown scratchpad                                              |
| `code.run` / `code.cancel`                                                | ⌘↵ / ⌘. | Run or cancel the shown scratchpad                                                   |
| `code.pickFolder`, `code.configureTarget`                                 | —       | Run in a local folder; edit an environment's target                                  |
| `code.closeTab`                                                           | ⌘W      | Close the shown tab                                                                  |
| `code.explainInDatabase`, `code.openFailingSql`                           | —       | Catalogue hand-offs: `{ payload: { runId, queryIndex } }`, `{ payload: { runId } }`  |
| `code.openInDatabase`                                                     | —       | `{ runId, queryIndex }`: the query in a plain query tab, values filled in            |
| `code.openRun`                                                            | —       | `{ runId }`, or asks for one: a stored run, read-only, in a tab of its own           |
| `code.showRunLog`                                                         | —       | `{ projectId }`: the Project timeline, filtered to the code applet                   |

Settings → {applet.code}: `code.timeoutSeconds`, `code.phpBinary`, `code.lens.slowQueryMs`, `code.history.maxRuns`,
`code.history.keepOutput`.

## Uses

- The core: `code.*` (scratchpads, environments, run, cancel, apply, lint, detect, class names, `queries.inline`,
  `history.*`, `exportMarkdown`), `projects.get` / `projects.resolve` / `projects.link` / `projects.writeFile`,
  `connections.list`, `safety.effectivePolicy`; the events `code.run.event`,
  `code.run.finished`, `projects.changed` and `settings.changed`.
- The shell: commands, dialogs, toasts, platform (`openDirectory`), the workspace store's `activeProject` and layout.
- Other applets only through command ids, guarded by `commands.exists`: `connections.open`, `query.newTab`,
  `database.openSqlWithPlan` and `database.openSqlAtError` (the hand-offs), `connections.new` (the picker's empty
  state), `shell.openInEditor` (an origin chip) and `shell.openTimeline` (Run log). Approvals are the safety ladder's, through the projects feature's
  `confirm` prompt; the workbench never draws one.

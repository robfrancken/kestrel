# deploys (the deploy applet)

Deploy applet design §4 (WP 15.5): a Project environment deployed to its linked Server, watched, cancelled and rolled
back. It is the deploy applet's only feature, so nothing in the applet crosses a feature boundary. It talks only to
`deploy.*` (and `projects.get`, `projects.writeFile`), never sees a secret or a `.env` value, and starts nothing on
arrival: hand-offs open UI.

## Where it shows

The shell shows the database applet's workspace (sidebar, tab strip, panels) only for the database applet; a later
applet gets its welcome view. So the feature's welcome view, `DeployWorkbench.vue`, is the applet's whole view: the
environments sidebar (sized and toggled like the shell's, in the applet's saved layout), and the shown environment or
the run opened over it. The design's target and run tabs (`deploy.target`, `deploy.run`) are the view's two pages; the
window keeps its choice (environment, sub-tab, open run) in `applets.deploy.data`.

## Pieces

- `stores/targets.ts`: the window's Project, its recipe (`deploy.recipe.get`) and its targets (`deploy.targets.list`),
  kept current by `projects.changed` and `deploy.run.changed`. Starting a deploy or a rollback that the core refuses
  `recipeNotApproved` calls `deploy.recipe.approve` (main's "Run a program?" box lists the commands) and, approved,
  tries again (the coordinator's change to D3). Saving the recipe offers to write the project file first.
- `stores/ui.ts`: what the window shows, the Deploy sheet, Create recipe's suggestion, and a Checks request.
- `stores/run.ts`: the run on screen. `deploy.runs.watch` routes its step and output events here; its log is read from
  the server first (`deploy.runs.log`), and output that arrives meanwhile is already in it. Approve sends the shown
  plan's hash; a `PREVIEW_REQUIRED` answer swaps the button for Refresh plan.
- `composables/view.ts`: pure rules (tones, step names, the plan's "Then:" line, flagged statements first, the commands
  a recipe approval covers, ages, the project file's path). `composables/recipe-form.ts`: the Recipe form as text
  fields, validated by the contract's own schema; saving keeps unknown keys and each environment's overrides.
  `composables/log.ts`: the run log's last 10,000 lines, ANSI codes stripped. `composables/releases.ts`: what the
  Server keeps, for the toolbar's live release and the Releases tab.
- `components/`: the workbench, sidebar, target view (toolbar, empty states, recipe approval, Activity, Releases,
  Recipe, Checks), run view (step list, plan panel, log) and the Deploy sheet. Server text (log lines, SQL, check
  details, the failed tail) renders as text, never HTML, and is never logged.

## Commands

| Command                                                                    | Keys | What it does                                                                       |
| -------------------------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------- |
| `deploy.deploy`                                                            | ⇧⌘D  | The Deploy sheet for the envelope's (or shown) environment, pre-filled; a link too |
| `deploy.cancel`                                                            | ⌘.   | Cancel the shown run (asks while `migrate` runs), or discard its plan              |
| `deploy.rollback`, `deploy.openTarget`, `deploy.runChecks`                 | —    | The environment's Releases, Activity, or Checks (which run)                        |
| `deploy.openDeploy`, `deploy.openFailedDeploy`, `deploy.previewMigrations` | —    | Catalogue hand-offs: `{ payload: { deployId } }` opens the run                     |

Palette verbs: "deploy", "roll back", "open deploys". Settings → {applet.deploy}: `deploy.historyLimit`. The target's
toolbar names the environment's effective deploy rung (the design's status bar shows only in the database workspace).

## Not yet

- Each environment's `overrides` are kept as the project file has them; the form doesn't edit them yet.
- The title bar's breadcrumb names only the applet: the shell builds it, and a later applet has no tab to add.

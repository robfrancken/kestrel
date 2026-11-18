# deploys (the deploy applet)

Deploy applet design §4 (WP 15.5): a Project environment deployed to its linked Server, watched, cancelled and rolled
back. It is the deploy applet's only feature, so nothing in the applet crosses a feature boundary. It talks only to
`deploy.*` (and `projects.get`, `projects.resolve`, `projects.writeFile`), never sees a secret or a `.env` value, and
starts nothing on arrival: hand-offs open UI.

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
- `stores/ui.ts`: what the window shows (an environment and its sub-tab, a run, or a Server's page, which the servers
  feature draws through its `deploy.server` tab type), the Deploy sheet, Create recipe's suggestion, and a Checks
  request.
- `stores/run.ts`: the run on screen. `deploy.runs.watch` routes its step and output events here; its log is read from
  the server first (`deploy.runs.log`), and output that arrives meanwhile is already in it. Approve sends the shown
  plan's hash; a `PREVIEW_REQUIRED` answer swaps the button for Refresh plan. On several Servers (deploy Phase 2 plan
  §3.7) the step list and log are the migrate Server's; the other legs' step events re-read the run, at most every
  500 ms.
- `stores/recent.ts`: the newest runs for Home's row (`deploy.runs.recent`, twenty), read again at most once a second
  as runs change. `composables/home.ts` is the row: the window's Project's newest run in words, and a notice while it
  failed or waits for approval. Once that run has gone out (or was cancelled or discarded), the row says how far its
  environment is behind ("Staging is 2 commits behind", `deploy.pending`), asked once per Home visit since it reads
  the Server; without an answer that can say, it keeps the run's line.
- `composables/view.ts`: pure rules (tones, step names, the plan's "Then:" line, flagged statements first, the commands
  a recipe approval covers, ages, the project file's path). `composables/recipe-form.ts`: the Recipe form as text
  fields, validated by the contract's own schema; saving keeps unknown keys and each environment's overrides. An
  environment's Servers, site, workers, scheduler and cron are lines too (`host migrate`, `name processes command`,
  `name m h dom mon dow command`). `composables/env.ts`: the Environment tab's rules (the `serverId` a call carries,
  the summary by key name, key names, the git host key Trust names).
  `composables/log.ts`: the run log's last 10,000 lines, ANSI codes stripped. `composables/releases.ts`: what the
  Server keeps, for the toolbar's live release and the Releases tab. `composables/handoffs.ts`: the run's hand-offs to
  other applets (deploy Phase 2 plan §3.8) as `{ command, args }`, each shown only while its command exists.
  `composables/smoke.ts`: an environment's smoke runs, or one deploy's (deploy Phase 4 plan §3.1.2), kept current by
  `deploy.smoke.changed`, and Run, which goes through `withApprovedRecipe` like a deploy. `composables/smoke-view.ts`:
  each result in words from the locale (rows and the first value, the type code returned, the class it threw, or why
  it didn't run), since the core keeps no text of a result.
  `composables/ci.ts`: push-to-deploy's status, plan, apply and workflow file (deploy Phase 4 plan §3.6), on every
  Server of the environment and every jump host on their routes (2.69.0), for the CI chosen (GitHub Actions or GitLab
  CI, remembered per Project environment in uiState). The private key never reaches the window: apply's result says only whether main's
  clipboard took it, and `copied: false` asks for a rotate. A Project or environment switch discards the open plan and
  reads the status again, dropping any answer for the one before, so Install key and copy it reaches only the Server
  on screen.
  A `PREVIEW_REQUIRED` apply drops the plan for Plan again; a `PREVIEW_REQUIRED` workflow write reads the status again.
  `composables/frames.ts`: the failed tail's PHP stack frames (`…/releases/<id>/app/X.php:42`, `… line 42`), matched
  by a strict pattern and linked only under the run's own release folder. `composables/logs.ts`: the Logs tab's lines
  (deploy Phase 4 plan §3.2), at most 5,000 a source, ANSI codes, control and bidi characters stripped once more, and
  the shown sources merged by time with the deploy markers from the Server's history (each deploy's start and finish
  after the first line, and the one live when it was written). `composables/logs-view.ts`: the tab's sources, the
  ones on screen (at most four) and their follows, which start only on Follow and stop when the tab goes away, a
  source is hidden or Follow is pressed again; a follow that ran out of time offers Keep following.
- `components/`: the workbench, sidebar (environments with their state in words, then saved Servers, then Add a
  server), target view (toolbar, empty states, recipe approval, and the tabs Overview, Releases, Recipe, Checks, Logs
  and Push to deploy; UI design pass, boards OrbEnv to OrbCI), the `.env` page its ··· menu opens (`EnvPage.vue`),
  run view (step list, each Server's leg with Roll back all, smoke checks for a run that succeeded, plan panel, log),
  the Deploy sheet. The Logs tab switches between Deploys (`LogsDeploys.vue`: a finished run's steps, read only),
  The app and nginx. `SmokeChecks.vue` is the run view's section and part of the Checks tab (with the environment's
  recent runs): the
  recipe's checks, Run on the press only, each result as text, and Roll back… after a failure, which opens Releases.
  Server text (log lines, SQL, check details, the failed
  tail) renders as text, never HTML, and is never logged. `CiTab.vue` is push-to-deploy: the gate note (CI deploys
  skip {brand}'s gate and migration preview), Set up, Update, Rotate and Revoke, each through `CiPlanPanel.vue` (the
  fingerprint and the CI secret's name, never the key, then the script, key line and workflow as they will be, and
  Install key and copy it), `CiResult.vue` for what applying did, and Write workflow file, which names its path and
  writes nothing before the press. GitLab CI's job shows the `include:` line for the user's `.gitlab-ci.yml`, with
  Copy. `CiPlaces.vue` lists each Server and jump host login with its state, and the plan shows each one's key line
  (`CiShowText.vue`).
- Hand-offs (workflows 8 and 9): the plan's migrations open in `database.openSqlReview` (not a link: it carries SQL),
  hidden while that command isn't registered or the environment has no linked connection. A failed run's tail links
  its stack frames to `shell.openInEditor` (`remoteRoot` the release folder), and its Investigate row offers
  `database.openConnection`, `code.newScratchpad` and, when asked, the `.env` keys changed since the last good deploy
  (`deploy.env.changedSince`): names only, or that there is no snapshot to compare with.
- The Environment tab's `.env` editor is write-only: keys by name, a value typed into a password field held only by
  the component (never a store), sent once on Save and cleared, and the change named by key only. The deploy key
  panel shows only the public half and its fingerprint, and the git host's fingerprints beside a note to compare
  them before Trust.

## Commands

| Command                                                                    | Keys | What it does                                                                       |
| -------------------------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------- |
| `deploy.deploy`                                                            | ⇧⌘D  | The Deploy sheet for the envelope's (or shown) environment, pre-filled; a link too |
| `deploy.cancel`                                                            | ⌘.   | Cancel the shown run (asks while `migrate` runs), or discard its plan              |
| `deploy.rollback`, `deploy.runChecks`                                      | —    | The environment's Releases, or Checks (which run)                                  |
| `deploy.openTarget`                                                        | —    | The environment at `{ payload: { tab? } }` (a target tab id), else its Activity    |
| `deploy.openDeploy`, `deploy.openFailedDeploy`, `deploy.previewMigrations` | —    | Catalogue hand-offs: `{ payload: { deployId } }` opens the run                     |
| `deploy.openServer`                                                        | —    | Hand-off `{ payload: { serverId, jobId?, provisionId? } }` opens the Server page   |
| `deploy.runSmokeChecks`                                                    | —    | Hand-off `{ payload: { deployId } }` opens the run at its smoke checks; runs none  |

Palette verbs: "deploy", "roll back", "open deploys". Settings → {applet.deploy}: `deploy.historyLimit`. Home: the
applet's row (`ctx.home.tool`). The target's
toolbar names the environment's effective deploy rung (the design's status bar shows only in the database workspace).

## Not yet

- Each environment's `overrides` are kept as the project file has them; the form doesn't edit them yet.
- The title bar's breadcrumb names only the applet: the shell builds it, and a later applet has no tab to add.

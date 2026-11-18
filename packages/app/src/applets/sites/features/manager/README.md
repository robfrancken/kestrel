# manager (the sites applet)

Local sites design §11 (WP 13.5, Phase 1): the sites sidebar, the shown site's header, its Overview, Logs and Settings
tabs, and Add site. Phase 2's first slice (WP 13.12a, §9): the Run branch dialog, branch sites with their branch line,
and their Reset database and Remove. Phase 2's Recipe slice (WP 13.12b, §4.3, §10.1): the Recipe tab with Save to
repository, and processes of the user's own in Settings. Phase 2's Services slice (WP 13.12c, §8, §10.4): the health
ladder in the Overview, the Services tab with Add services, the Laravel log in the Logs tab and the header's direct URL.
Its Home and palette slice (WP 13.12d, §10.5, §4.6; UI design pass §3): Home's row for the applet, the palette verbs, and the site view's
hand-offs to other applets. Phase 3 (the local sites Phase 3 plan, WP 13.15c to 13.22b): the runtimes panel with its
installs, the System integration panel (`.test` names, HTTPS through the local CA, ports 80 and 443), the native
services panel, the Share dialog with its QR code and indicators, the parity view, simple mode with the idle setting,
and adopting worktrees. The capture and snapshot design's slices (WP 13.20e, 13.19d): the Requests tab and a branch
site's Snapshots. It is the sites applet's only feature, so nothing in the applet crosses a feature boundary.

## Where it shows

The shell shows the database applet's workspace only for the database applet; a later applet gets its welcome view. So
the manager's welcome view, `SitesManager.vue`, is the applet's whole view: the sites sidebar (sized and toggled with
⌘B like the shell's, in the applet's saved layout), the shown site or an empty state, and the Add site dialog. The
window's selected site, its tab and the process its Logs tab shows are kept in the window's `applets.sites.data`
(`WorkspaceState`, spec 02 §2.10), which the shell persists.

## Pieces

- `stores/sites.ts`: the sites (`sites.list`, "This project" first for the window's Project), kept current by the
  broadcast `sites.changed` and `sites.state`; a state change that moves a process re-reads the site, so its URL
  follows the web process's port. Start, Restart and Stop answer once spawned: readiness and trouble arrive as
  `sites.state`, never as a failed request. The detected PHP and Node runtimes (`sites.runtimes`), read once.
- `stores/ui.ts`: the selected site (else the active Project's first, or its empty state), the tab, the Logs tab's
  process, the Add site dialog's folder, and a request to open Settings' Add a process form. Another Project shows its
  own site first.
- `stores/recipe.ts`: the shown site's recipe (`sites.recipe.get`: the section, its state, whether the next start asks
  main's box, and the command lines it would show), the suggestion while the file has no section
  (`sites.recipe.suggest`, read once), and Write project file (`sites.recipe.save`; a Project without a project file
  asks before `projects.writeFile`). Read again on `sites.changed` and `projects.changed`, and whenever the tab shows.
- `stores/health.ts`: the shown site's health ladder (`sites.checks`, read again as its processes change), Check
  migrations (`migrations: true`, only when asked: it boots the app; the count stays shown until the next check), and
  a rung's fix (`sites.fixCheck`), whose task the Logs tab then follows. Whether this computer resolves `*.localhost`
  is one lookup per core lifetime, so the last ladder that said tells Open in browser to use the direct URL.
- `stores/managed.ts`: managed runtimes (local sites Phase 3 plan §3.1): the runtimes panel's list
  (`sites.managed.list`), each install in flight from `sites.managed.progress`, the last failure of each, Cancel and
  Delete download (which asks first), and the confirmation every download waits for (size, host and licence; nothing downloads before Download).
  A health rung's install (`installPhp`, `installNode`) goes through the same confirmation, then installs exactly the
  build it named (`sites.managed.install`); the ladder reads itself again once the install ends.
- `stores/system.ts`: System integration (local sites Phase 3 plan §3.2): `.test` names, HTTPS through the local CA,
  and ports 80 and 443 (`sites.system.list`, kept current by `sites.system.changed`), and the preview dialog. Preview,
  Turn on, Undo and Undo everything all show `sites.system.preview` first; Confirm sends each preview's hash, so a plan
  that changed since is shown again (`PREVIEW_REQUIRED`) instead of run. Where the core can't ask for admin, the
  preview is the script to run by hand (Copy), and the row's Check records it (`sites.system.check`). The ports toggle
  (macOS, Windows) runs its preview straight away only while that preview has no step.
- `stores/native.ts`: native services (Phase 3 plan §3.3): the panel's instances (`sites.native.list`, kept current by
  `sites.native.changed` and by each managed install that ends), Start, Stop, the one log shown, and Remove. Install
  goes through the runtimes' confirmation; Remove with the data sends the id the user typed. Instances hold no password
  (Q10), so neither the `.env` lines nor Open in database's URL carry one.
- `stores/shares.ts`: sharing (Phase 3 plan §3.4): the site the Share dialog is open for, the tools and LAN addresses
  (`sites.shares.tools`), and each live share's key, in memory only for Copy and the QR code (`sites.shares.start` and
  `link` hand it out; it never rides in `Site.url`). Nothing is shared until the user presses Start; a start that
  rejects because Stop was pressed meanwhile says nothing. A tunnel token goes to the core once
  (`sites.shares.setToken`) and the store keeps only whether one is set.
- `stores/parity.ts`: parity with the server (Phase 3 plan §3.5, workflow 12): opening the view reads nothing; Compare,
  the user's press, runs `sites.parity`, whose SSH session may ask about a host key or for a password. Only key names
  and whether each is set reach it.
- `stores/worktrees.ts`: the Project's worktrees git lists with no site yet (`sites.branches.worktrees`), for the
  sidebar's Worktrees not running here, and Adopt (`sites.branches.adopt`): a branch site of the user's own, which
  {brand} never removes, resets or updates.
- `stores/requests.ts`: the request inspector (capture and snapshot design §8.4): the shown site's requests, newest
  first, a page at a time, kept current by `capture.requests.added`, the request shown whole, and the capture mode. Only
  `RecordAppPress.vue` turns the app side on, after its explanation.
- `stores/snapshots.ts`: a branch site's Snapshots (WP 13.19d): its database's snapshots, kept current by
  `snapshots.changed`; Restore and Remove show the core's plan whole first, and apply it by its id.
- `stores/services.ts`: the shown site's services (`sites.services.list`), read when the tab opens, after each action
  and every 5 s while it shows; start (Start all or one), stop, one-shot logs, and Add services (`sites.services.add`,
  whose `.env` lines are shown with Copy, never written). Where Compose can't keep published ports on loopback
  (`loopbackOnly: 'unsupported'`, or a `lanPorts` refusal), a start waits for the user's yes after the ports are listed,
  then sends `allowLan`.
- `stores/logs.ts`: the one process the Logs tab follows (`sites.logs.follow` while the tab shows it, `unfollow` when
  it goes); the newest page, earlier pages as the user scrolls up, and `sites.log` lines appended past the end. Lines
  that arrive while a page is read wait for it; a rotation or a clear (`reset`) reads the end again.
- `stores/branch.ts`: the Run branch dialog: what it plans (a branch of a Project, or a branch site's `resetDatabase`
  or `remove`), the plan `sites.branches.plan` built (asked again after a pause while the ref field is typed in), and
  the run this window applied with `sites.branches.apply({ planId, typed? })`, followed through the origin-routed
  `sites.branches.progress` and `.finished` (events that come before apply answers wait for its run id). A plan that
  changed (`PREVIEW_REQUIRED`) is asked again and shown with a notice. Closing the dialog leaves the run going; the
  branch line's Show progress opens it again.
- `composables/branch.ts`: the dialog's rules: the ref field (a branch, `origin/<branch>`, `refs/heads/<branch>`, or a
  pull request as `#<n>` or `refs/pull/<n>/head`, run as `pr-<n>`), the hand-off's pre-fill (its ref and pull request
  hold while the field shows its branch), the plan request, step labels, `.env` rows (a masked one has no value), the
  database choices (`copy` for SQLite only), the typed text a dirty worktree's remove needs, and progress from the
  events. The branch site's run log is its `branch-run` log, which the Logs tab offers for a branch site.
- `composables/recipe-form.ts`: the Recipe tab's form and the `sites` section it writes. A command edits as one line of
  tokens (plain tokens bare, the rest single-quoted) and splits back into the same argv; nothing is a shell. Saving keeps
  keys this version doesn't know at every level; a removed detected process is written as `null`. Errors are the
  contract's `SitesProjectSectionSchema`, per field path. Also the new-process name rule and a personal command read
  back from the box's lines.
- `composables/view.ts`: the rules as plain functions: the state pill's tone, the header's one primary action, a
  process's actions, the sidebar's groups and default site, the argv as text, uptime, name and port validation, and
  the site a palette verb acts on (the main site linked to the
  envelope's environment).
- `composables/handoffs.ts`: the site view's hand-offs as plain functions: Open database (a branch's server database
  by name on its connection, a branch's SQLite file in Quick connect, a main site's environment connection), Tinker here
  (`code.newScratchpad`, with the branch site's id), a branch's runs on the timeline, and New {applet.database}
  connection from .env (`database.connectionFromEnv`, B7). Each shows only while its command exists.
- `composables/log-buffer.ts`: the Logs tab's lines as values (newest page, older pages, followed lines, a 20,000-line
  cap that drops the oldest) and Follow's "at the end" test.
- `composables/health.ts`, `composables/services.ts`: the ladder's and the Services tab's rules as plain functions: the
  rungs shown, the first failing one and its one action (the core's fix, or for an empty APP_KEY the command to copy),
  the URL Open in browser takes, what Start all starts, the ports other computers could reach, and the `.env` text.
- `composables/native.ts`, `composables/shares.ts`, `composables/parity.ts`, `composables/requests.ts`: the native
  services panel's, the Share dialog's, the parity view's and the inspector's rules as plain functions (a row's one
  action, the visitor URL with `?share-key=` appended, minutes left, `viteNotShared`, extensions "not compared" while a
  PHP is unknown, Copy as cURL without redacted headers).
- `composables/rung.ts`: a ladder rung's one action, shared by the Overview and simple mode: a managed install through
  the runtimes' confirmation, the core's fix, or the command an empty APP_KEY needs, copied. `composables/prepare.ts`:
  simple mode's Start, the ladder's actions in order (install PHP or Node, Composer, the packages, the `.env`), each
  behind its usual approval, then the site's start; a declined or failed step stops the walk.
- `composables/project.ts`: the Project a view needs (its name, folder and environments), read again when it changes.
- `composables/runtimes.ts`: the runtimes panel's rows by kind (newest first), sizes in megabytes, and an install's
  progress in words. `composables/system.ts`: the System integration rows' rules (Turn on, Undo or the ports toggle;
  Undo everything's order, ports then CA then names; a main site's `.test` name missing from the hosts block).
- `composables/pick.ts`: the folder (granted for purpose `project`, ROB-121) and the PHP binary, from main's dialogs,
  or typed in a browser.
- `components/`: the sidebar (`SitesSidebar`, `SiteItem`), the site (`SiteView`, `SiteHeader`, `BranchLine` for a
  branch site, `SiteOverview` with `ProcessRow` and `SiteHealth`, `SiteLogs` with its virtualised view (the Laravel log
  and fix tasks beside the processes; no Delete log… for the Laravel log), `SiteServices` with `AddServicesDialog`,
  `SiteSettings`,
  `SiteRecipe` with `RecipeProcessRow` and `RecipeInput`; `AddProcessForm` is shared by Recipe and Settings),
  `AddSiteDialog`, `PhpPicker` (shared by Add site and Settings; a wrapper is listed but disabled; Settings' Get PHP
  beside it opens the runtimes panel), `RuntimesPanel` (from the sidebar's Runtimes button) with
  `RuntimeInstallConfirm`, `SystemPanel` (from the sidebar's System integration button) with `SystemPreviewDialog` (each
  step's path, whole content and argv as text, never HTML; the header's Update hosts file opens it too),
  `NativeServicesPanel` (from the sidebar's Services button) with `NativeServiceRow` and `NativeRemoveDialog`,
  `ShareDialog` with `ShareQr` (drawn from `<rect>` elements), `ShareTokens` (write-only fields) and the header's
  `SharePill`, `ParityView`, `SimpleSiteView` (simple mode's one Start, the URL and one sentence, with Details for the
  full view), `SiteRequests` with `RequestDetail`, `RequestQueries` and `RecordAppPress`, `SiteSnapshots` with
  `SnapshotPlanDialog`, `RecipeStatus` and `RecipeBranchFields` in the Recipe tab, `SitesEmpty`, and `BranchDialog` with
  `BranchPlanView` (the plan as the core sent it) and `BranchProgress`.

## Commands

| Command                     | Keys | What it does                                                            |
| --------------------------- | ---- | ----------------------------------------------------------------------- |
| `sites.add`                 | ⌘N   | Add site; the active Project's folder when it has no site yet           |
| `sites.toggle`              | ⌘↵   | Start the shown site, or stop it                                        |
| `sites.restart`             | ⌘R   | Restart the shown site                                                  |
| `sites.openInBrowser`       | ⌘O   | Open the shown site's URL                                               |
| `sites.showLogs`            | ⇧⌘L  | The Logs tab                                                            |
| `sites.openInEditor`        | —    | `shell.openInEditor` on the site's folder                               |
| `sites.openSite`            | —    | Hand-off for `sites/site` links (catalogue workflow 7): the site's view |
| `sites.openProject`         | —    | Hand-off (workflow 5, never a link): Add site with `payload.rootPath`   |
| `sites.runBranch`           | —    | Hand-off (workflow 7, linkable): the Run branch dialog, pre-filled      |
| `sites.removeBranch`        | —    | The shown branch site's remove plan; the git branch stays               |
| `sites.resetBranchDatabase` | —    | Hand-off (workflow 7, never a link): the branch site's reset plan       |
| `sites.startSite`           | —    | Palette verb "start site": starts the environment's site and shows it   |
| `sites.openSiteUrl`         | —    | Palette verb "open site": opens the environment's site, from any applet |
| `sites.runBranchNamed`      | —    | Palette verb "run branch <name>": Run branch pre-filled; runs nothing   |
| `sites.openDatabase`        | —    | The shown site's database in the database applet                        |
| `sites.tinker`              | —    | A scratchpad in `code` that runs in the shown site                      |
| `sites.showBranchRuns`      | —    | The shown branch site's runs on the Project's timeline                  |
| `sites.openRequest`         | —    | Hand-off (workflow 6): a recorded request in the Requests tab           |
| `sites.compareEnvironment`  | —    | Hand-off (workflow 12, linkable): the parity view; reads nothing yet    |

Every key is the applet's own (spec 03 §7.1): they don't clash with the database applet's ⌘N, ⌘R or ⇧⌘L.

Settings → {applet.sites}: `sites.basePort`, `sites.stopOnQuit`, `sites.autoRestart`, `sites.routerPort`,
`sites.worktreesFolder`, `sites.containerRuntime`, `sites.simpleMode` and `sites.idleMinutes`. The System integration
panel reads `sites.dnsPort` and moves `sites.routerPort` and `sites.httpsPort` for ports 80 and 443. The core refuses
a new `sites.dnsPort` while .test names is on (`testNamesOn`), and the setting's row says to turn .test names off
first.

## Uses

- The core: `sites.list`, `get`, `detect`, `create`, `update`, `remove`, `start`, `restart`, `stop`, `logs.read`,
  `logs.follow`, `logs.unfollow`, `logs.clear`, `runtimes`, `checks`, `branches.plan`, `branches.apply`,
  `branches.cancel`, `recipe.get`, `recipe.suggest`, `recipe.save`, `fixCheck`, `services.list`, `services.start`,
  `services.stop`, `services.add`, `services.logs`, `managed.*`, `system.list`, `system.preview`, `system.apply`,
  `system.undo`, `system.check`, `native.*`, `shares.*`, `parity`, `branches.refs`, `branches.worktrees`,
  `branches.adopt`, `capture.*` (the inspector's), `snapshots.list`, `snapshots.plan`, `snapshots.apply`,
  `projects.get` and `projects.writeFile`; the events `sites.changed`, `sites.state`, `sites.log`,
  `sites.branches.progress`, `sites.branches.finished`, `sites.managed.progress`, `sites.system.changed`,
  `sites.native.changed`, `capture.requests.added`, `snapshots.changed` and `projects.changed`.
- The shell: commands, dialogs, toasts, platform (`openDirectory`, `openFile`, `openExternal`, `showItemInFolder`,
  clipboard), the workspace store's `activeProject` and layout.
- Main: `openExternal` opens a site's `http:` URL only on a loopback host with an explicit port, a `*.localhost` or
  `*.test` name (whose port may be left out for 80), or Mailpit's loopback UI (`isAllowedExternalUrl`).
- The shell's Home: the applet's row (`ctx.home.tool`, `composables/home.ts`): where the window's Project's main site
  runs, and a notice when one stopped unexpectedly, whose button opens its logs.
- Other applets only through command ids, each guarded by `commandExists`: `shell.openInEditor`,
  `database.openConnection` (with `payload.database`), `database.openEnvironmentConnection`,
  `connections.quickConnect`, `code.newScratchpad` (with `payload.siteId`) and `shell.openTimeline`.

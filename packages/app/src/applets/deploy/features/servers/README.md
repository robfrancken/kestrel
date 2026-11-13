# servers (the deploy applet's Server page)

Deploy Phase 2 plan §3.1–§3.5, PRs 14 and 15 (WP 15.15a, 15.15b): a saved Server's page. Its Overview reads the
read-only probe, each section shows what {applet.deploy} manages there with its drift, Activity lists the Server's
jobs, and every change goes through Review changes. Deploy Phase 3 plan §3.8, PR 7 (WP 15.19a) adds the Provision tab,
and PR 8 (WP 15.19b) its runs, their history and the deploy user's Server. Deploy Phase 4 plan §3.3, PR 6 (WP 15.24)
adds the Audit tab, and §3.4, PR 8 (WP 15.25) the Backups tab. It talks only to `deploy.servers.*`, `deploy.changes.*`,
`deploy.jobs.*`, `deploy.provision.*`, `deploy.audit.*`, `deploy.backups.list`, `deploy.recipe.get` (read-only),
`servers.get`,
`servers.list` and `servers.create` (the deploy user's record, with nothing secret). It never sees a secret, never
takes a sudo password, and starts nothing on arrival: Apply and Provision change a Server only after their rung asks,
and only Continue resumes a provisioning run this machine lost.

## Where it shows

The shell shows a later applet only through its welcome view, which is the deploys feature's workbench. So this
feature registers the Server page as the tab type `deploy.server` (`components/ServerView.vue`, payload
`{ serverId, jobId?, provisionId? }`: a job opens Activity at it, a provisioning run the Provision tab, read only), and
the workbench draws that tab type through the shell's registry when `deploy.openServer` asks, as the query tab draws
other features' result views. Neither feature imports the other. The deploys feature owns
the navigation: the sidebar's Servers group runs `deploy.openServer`, its UI store keeps `serverId` in the window's
`applets.deploy.data` beside the open run, and selecting an environment or opening a run closes the page.

## Pieces

- `stores/page.ts`: the Server on screen, its probe (`deploy.servers.probe`), its managed state
  (`deploy.servers.state`), each linked environment's project-file settings (`deploy.recipe.get`, for the sections'
  read-only site, workers and cron) and the sub-tab. A job that ends on it, or a project file that changed, reads them
  again.
- `stores/jobs.ts`: Activity (`deploy.jobs.list`, kept current by `deploy.job.changed`) and the job on screen
  (`deploy.jobs.get`, which re-attaches a detached job; its log from the Server; then the step and output events
  `deploy.jobs.watch` routes here). Only step changes are announced.
- `stores/changes.ts`: Review changes. `review(serverId, request)` plans (`deploy.changes.plan`); Apply sends the hash of
  the change set on screen, and the job opens in Activity; a `PREVIEW_REQUIRED` answer, or a change set past its
  15 minutes, swaps Apply for Review again. Closing the sheet discards the change set on the core, so a request's values
  (a TLS email) aren't kept.
- `stores/provision.ts`: the Provision tab. `deploy.provision.check` when the tab first shows (read-only), the form,
  and the plan (`deploy.provision.plan`). Plan reads the form with the contract's schema first, so a pasted key with
  options never reaches the core. Provision sends the hash of the plan on screen, the `provision` rung asks, and the
  run opens in the tab. A `PREVIEW_REQUIRED` answer, or a plan past its 15 minutes, swaps Provision for Plan again.
  On a Server linked to Project environments, the form's Environment select sends the one chosen as the plan's
  `context` (its timeline and rung); the default is the Server's own tag, sent as no context. The hash covers the
  context, so another choice is another plan to approve.
  Discard, or leaving the Server, discards the plan on the core.
- `stores/audit.ts`: the Audit tab. `deploy.audit.last` when the tab first shows; `deploy.audit.run` only on Run audit
  (read-only, on the Server and here). Fix closes a provisioning run on screen, sets the finding's fields in the
  Provision form (`stores/provision.ts`'s `fix`, which names the finding above the form) and shows the Provision tab.
  Nothing is planned or applied: the user does that there.
- `stores/backups.ts`: the Backups tab's listing (`deploy.backups.list`, read-only), read when the tab shows and again
  when a job on the Server ends. Its changes go through `stores/changes.ts` like every other section's.
- `stores/runs.ts`: the Server's provisioning runs from this machine (`deploy.provision.list`, kept current by
  `deploy.provision.changed`) and the run on screen. Opening one only reads it (`deploy.provision.get`, which follows
  the current job and never starts the next); each change reads it again, and only the newest read counts. Continue is
  `deploy.provision.resume`, for a `detached` run only; Cancel is `deploy.provision.cancel`. After a run that finished,
  **Save a server** creates the deploy user's record from the provisioning login's (`servers.create`).
- `stores/page.ts` also keeps the other saved Servers on the same machine (`servers.list`, `isSameMachine`, another
  user, root's first), so a deploy user's page names the record to use for server changes instead of the sudo hint.
- `composables/audit.ts`: the fields each finding's Fix sets (root login off, or keys only when root is the login;
  unattended upgrades; fail2ban; none for the ssh and firewall modules, which every plan runs) and each severity's tone.
- `composables/backups.ts`: the backup form as typed, the install request it makes (read with the contract's
  `BackupChangeRequestSchema`, so each bad field is named, and a new backup can't take another's name), the form for a
  backup the Server has, the engine the probe found, and a dump's size.
- `composables/view.ts`: pure rules (job tones, `sudo -n -- <argv>` as shown, diff lines, sizes, uptime, a change
  request in words, the rung line). `composables/provision.ts`: the Provision tab's (the form from the recorded profile
  or the suggestion, the keys checklist with each key once by fingerprint, a pasted key checked with the contract's
  rules, the profile Plan sends or the first field it gets wrong, and whether the Server records a profile).
  `composables/run.ts`: the run's (the job the run view follows, each state's tone, the same machine's other records,
  and the deploy user's record).
  `composables/context.ts`: the feature context for the stores, and refusals worded from the locale by `data.reason`
  (a firewall lockout's address and port, an unsafe value's field, never the value).
- `components/`: `ServerView` (the header as drawn in the UI design pass v2, board OrbServer: the name, Reachable,
  the login and system as chips, Run checks and Edit in Settings; the tabs; the sheet), `BackupsPage` (an
  environment's Backups and heartbeats, board OrbBackups: the payload's `section: 'backups'`, opened from the
  environment's ··· menu, with "← <environment>" back through `deploy.openTarget`, the last backup in figures and the
  Backups and Heartbeats sections), `OverviewTab` (What runs here as cards, Serves with Open, how it was set up, the
  machine's facts), the sections, `ActivityTab`
  (its runs and jobs, each an `ActivityRow`) and `JobView`, `ChangeSetSheet` with `OperationList` and `UnifiedDiff`.
  Diffs, job output and the failed tail are the Server's own text: they render as text nodes, never HTML, and are
  never logged.
- The sections, each through `ServerSection` (rows with their actions; the `sudoRequired` empty state instead without
  root or passwordless sudo):
  - `SitesTab`, `WorkersTab`, `CronTab`: an `EnvironmentCard` per linked environment, with its project file's
    settings read-only, **Edit in recipe** (`deploy.openTarget` at the Recipe tab, for the window's own Project), what the Server holds,
    and `ManagedFiles`: each managed file with its `DriftBadge`. A hand edit offers Apply (its change set shows the
    edit it replaces) or Keep live, whose sheet shows the hand edit itself: the diff from the text the Server's last
    job wrote there (the job whose file text has the hash the header names, from `deploy.jobs.list` and
    `deploy.jobs.get`, through the shared line diff). An out-of-date, missing or foreign file offers Review changes.
  - Sites also removes a site and issues or removes its certificate. The optional Let's Encrypt email is component
    state: Review changes takes it out of the field, and closing the sheet discards the change set that held it.
    Issue says that it accepts the Let's Encrypt Subscriber Agreement (certbot's `--agree-tos`) and links Let's
    Encrypt's legal repository, opened through the shell's `openExternal`.
  - `PhpTab` installs, removes and sets the CLI default; `ServicesTab` offers each service what its state allows.
  - `FirewallTab` turns ufw on or off; `RuleEditor` edits the rules in ufw's order, checks each with the contract's
    schema, and reviews the whole list. The core's lockout guard refuses a list that drops this machine's SSH session
    (the refusal names the address and port), and the job reverts unless a fresh connection reaches the Server.
- `ProvisionTab`: the preconditions, each with what the Server said and, when one fails, its fix from the locale (no
  form then, only Check again); the check's warnings; then `ProfileForm` (with `AuthorizedKeys`: the login's keys as a
  checklist, a line with options listed but never offered, and Add a public key), or `ProvisionPlan` once Plan made one.
  The plan lists every module with its state and what its check found, its change sets on demand through
  `OperationList` (each file's diff through `UnifiedDiff`), the warnings, the hosts the Server will reach and the rung,
  then Provision and Discard. Keys, comments, what a module found and diffs render as text. A run of the Server that
  hasn't finished is named above the form, with Open.
- `ProvisionRun`: a run in the Provision tab. The modules with their states, the current module's job through
  `JobView` (`embedded`: the run's Cancel replaces the job's, and there is no Back), whose logins a waiting guard
  checks, Continue for a run this machine lost, why it stopped and Plan again with its profile, and once it finished,
  **Save a server for deploy@…** (or Open, once saved) and **Link environments** (`projects.showOverview`). Activity
  lists the runs above the jobs, and one opens here. The Overview offers **Provision this server** while a supported
  Server it can change records no profile (`/etc/<exe>/provision.conf` in the managed state).
- `BackupsTab`: each backup timer with its engine, database, schedule and retention, its next and last run, the
  heartbeat that pings after it, and its dumps by name, size and time, all as text nodes; **Edit**, **Run now**,
  **Remove** (the install's undo: the timer and its files go, the dumps stay) and **Remove with dumps** (the
  destructive rung), each through Review changes. `BackupForm` adds or edits one (the name stays when editing): each
  value is checked on its field once changed or on Review, and there is no field for a password, since dumps log in by
  socket or peer authentication. Without root or passwordless sudo the section says what to add and reads nothing.
- `AuditTab`: Run audit, the last audit's time, what a partial audit left out (with the sudoers hint), each finding with
  its severity, what it means and **Fix in <module>** when a provisioning module fixes it, then the listening ports,
  the admin groups' members and whether sudo asks them for a password, and the security updates waiting. Subjects,
  addresses, process and user names are the Server's own text: they render as text nodes.

## Not yet

- `UnifiedDiff.vue` is this feature's own. If another feature needs one, it moves to `packages/app/src/shared/`.

# servers (the deploy applet's Server page)

Deploy Phase 2 plan §3.1–§3.5, PR 14 (WP 15.15a): a saved Server's page. Its Overview reads the read-only probe, each
section shows what {applet.deploy} manages there, Activity lists the Server's jobs, and every change goes through
Review changes. It talks only to `deploy.servers.*`, `deploy.changes.*`, `deploy.jobs.*` and `servers.get`. It never
sees a secret, never takes a sudo password, and starts nothing on arrival: Apply is the only button that changes a
Server, and the change set's rung asks first.

## Where it shows

The shell shows a later applet only through its welcome view, which is the deploys feature's workbench. So this
feature registers the Server page as the tab type `deploy.server` (`components/ServerView.vue`, payload
`{ serverId, jobId? }`), and the workbench draws that tab type through the shell's registry when `deploy.openServer`
asks, as the query tab draws other features' result views. Neither feature imports the other. The deploys feature owns
the navigation: the sidebar's Servers group runs `deploy.openServer`, its UI store keeps `serverId` in the window's
`applets.deploy.data` beside the open run, and selecting an environment or opening a run closes the page.

## Pieces

- `stores/page.ts`: the Server on screen, its probe (`deploy.servers.probe`), its managed state
  (`deploy.servers.state`) and the sub-tab. A job that ends on it reads the probe and the state again.
- `stores/jobs.ts`: Activity (`deploy.jobs.list`, kept current by `deploy.job.changed`) and the job on screen
  (`deploy.jobs.get`, which re-attaches a detached job; its log from the Server; then the step and output events
  `deploy.jobs.watch` routes here). Only step changes are announced.
- `stores/changes.ts`: Review changes. `review(serverId, request)` plans (`deploy.changes.plan`); Apply sends the hash of
  the change set on screen, and the job opens in Activity; a `PREVIEW_REQUIRED` answer, or a change set past its
  15 minutes, swaps Apply for Review again. Closing the sheet discards the change set on the core, so a request's values
  (a TLS email) aren't kept.
- `composables/view.ts`: pure rules (job tones, `sudo -n -- <argv>` as shown, diff lines, sizes, uptime).
  `composables/context.ts`: the feature context for the stores, and refusals worded from the locale by `data.reason`
  (a firewall lockout's address and port, an unsafe value's field, never the value).
- `components/`: `ServerView` (header, Refresh, the eight tabs, the sheet), `OverviewTab`, the read-only sections
  (`SitesTab`, `PhpTab`, `ServicesTab`, `WorkersTab`, `CronTab`, `FirewallTab`, each through `ServerSection`, which
  shows the `sudoRequired` empty state instead without root or passwordless sudo), `ActivityTab` and `JobView`,
  `ChangeSetSheet` with `OperationList` and `UnifiedDiff`. Diffs, job output and the failed tail are the Server's own
  text: they render as text nodes, never HTML, and are never logged.

## Not yet

- The sections' actions (drift's Apply and Keep live, sites, PHP, services, workers, cron and the firewall editor) are
  PR 15's. Until then nothing on the page opens Review changes, so the sheet's browser cases come with PR 15; the unit
  tests drive it through `useChangesStore().review`.
- `UnifiedDiff.vue` is this feature's own. If another feature needs one, it moves to `packages/app/src/shared/`.

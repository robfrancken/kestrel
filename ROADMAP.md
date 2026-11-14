# Kestrel roadmap

Kestrel is a free, open-source suite of desktop developer tools for macOS, Windows and Linux. It is six applets in one app, **Nebula**, **Comet**, **Outpost**, **Airlock**, **Orbit** and **Pulsar**, that work together through **Projects**: a Project ties a code folder to its environments, databases and servers, so every applet knows what it's working on and how careful to be.

This file lays out the plan for the suite and for each applet, and says where each part stands. Read it top to bottom: first what every applet shares, then the applets in the order they ship, then what a release still needs. It lists features, not dates, and it isn't a promise: the order can change as people use Kestrel and tell us what they need.

| Status           | Meaning                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Done**         | Built and merged into the development branch. Nothing has been released yet: each applet waits for a release of its own. |
| **In progress**  | Being built now.                                                                                                         |
| **Planned**      | Designed and on the plan, not built yet.                                                                                 |
| **Needs a spec** | Agreed in principle. The design comes first.                                                                             |

Links go to the user guide in [`docs/site`](docs/site) where a page exists.

## The suite

What every applet shares: one window, one design language, Projects and the safety rules that come with them.

**Done**

- **App shell and title bar:** one window with a sidebar that names each applet, tabs that come back after a restart, pages for Settings and Projects, and a title bar that shows where you are. [Guide](docs/site/guide/window.md)
- **The status bar under the applet column,** so the sidebar runs to the bottom of the window. [Guide](docs/site/guide/window.md#the-status-bar)
- **More than one window,** each with its own applet and tabs. [Guide](docs/site/guide/window.md#more-than-one-window)
- **Command palette:** every command in one place, with verbs and shortcuts for each platform. [Guide](docs/site/guide/command-palette.md#the-command-palette)
- **Hand-offs, links and notifications:** one applet hands its work to another, a hand-off can be shared as a link that asks before it opens, and notifications can carry one. [Guide](docs/site/guide/command-palette.md#links)
- **Design language:** the foundations, the shell and a pass over every applet in one visual language.
- **The v2 design pass:** every applet's screens, Home, Settings, the shell's menus and patterns (empty states, errors, loading, toasts) and the confirmations, redrawn with one set of parts: icon tiles, status badges, stat tiles, list cards, segmented tabs and a type-to-confirm field for production.
- **Themes:** thirteen built-in themes on the design language's colour scale, plus custom themes and import from VS Code. [Guide](docs/site/guide/settings.md#appearance)
- **Projects and environments:** a Project links a folder to its databases and servers per environment, with a Project picker and an environment picker at the top of the sidebar, and keeps a timeline of what happened on its protected environments. [Guide](docs/site/guide/projects.md#the-project-timeline)
- **Servers:** SSH servers saved once and shared by every applet. [Guide](docs/site/guide/servers.md)
- **The safety ladder:** a rung for each kind of risky action (write, destructive, running code, deploy, provision), set per environment, with team floors from a Project's file. [Guide](docs/site/guide/safety.md)
- **Home:** your Projects, databases, servers and recent activity in one place. [Guide](docs/site/guide/home.md)
- **The egress ledger and offline guarantees:** Kestrel connects only to hosts you configured or asked for, never to a service run by the project, and lists every host it reached in **Settings → Network**. [Guide](docs/site/guide/settings.md#network)
- **Startup safety:** the safety rules are in force from the moment the app starts.
- **Coding agents (MCP):** an MCP server that lets the coding agent you use query your databases through the safety ladder, and read review findings, captured requests and deploy history. [Guide](docs/site/guide/mcp.md)
- **Sync:** connections, saved queries, snippets and settings kept the same on each of your computers, through a folder or a git repository you choose. [Guide](docs/site/guide/sync.md)
- **The user guide:** a section for each applet, with screenshots, and a tour that tries every tool in 15 minutes. [Guide](docs/site/index.md), [Tour](docs/site/guide/tour.md)

## Nebula: Databases

A fast, safe desktop client for PostgreSQL, MySQL, MariaDB and SQLite, built to be trusted with production. Nebula is the first applet to ship.

### 1.0: Done, release pending

- **Connections:** PostgreSQL, MySQL and MariaDB, and SQLite; SSH through one or more hops with host-key trust; TLS. [Guide](docs/site/database/connections.md)
- **The explorer and Open Anything:** the object tree, and a fuzzy search for any object, saved query or connection by name. [Guide](docs/site/database/navigation.md)
- **The data grid:** virtualised to millions of rows, with editing and copy and paste. [Guide](docs/site/database/data-grid.md)
- **The table browser:** pages, row counts, sorting and filters. [Guide](docs/site/database/data-grid.md#open-a-table)
- **The SQL editor and query workspace:** autocompletion from your schema, history, saved queries and streaming results. [Guide](docs/site/database/sql-editor.md)
- **The structure editor:** tables, columns, indexes and foreign keys, with a preview of the DDL. [Guide](docs/site/database/structure.md)
- **Import, export, backup and restore.** [Guide](docs/site/database/import-export-backup.md)
- **Safe mode and environment tags.** [Guide](docs/site/database/safety.md)
- **Settings.** [Guide](docs/site/guide/settings.md)
- **Import from other tools:** TablePlus, DBeaver, Beekeeper Studio and Sequel Ace. [Guide](docs/site/database/migrate/tableplus.md)
- **Performance budgets,** checked by automated tests.
- **An accessibility and polish audit.** [Report](docs/audits/1.0.md)

### 1.x: Done

- **Foreign-key picker:** choose a referenced row instead of typing its key. [Guide](docs/site/database/data-grid.md#pick-a-value)
- **Bulk edit:** edit several rows together. [Guide](docs/site/database/data-grid.md#edit-several-rows)
- **Vim mode** in the SQL editor. [Guide](docs/site/database/sql-editor.md#vim-mode)
- **Startup SQL and pre-connect commands.** [Guide](docs/site/database/connections.md#startup-sql)
- **SQL files on disk:** open, edit and save `.sql` files. [Guide](docs/site/database/sql-files.md)
- **A new start page.** [Guide](docs/site/database/connections.md#the-start-page)
- **The grid fills its width.**
- **Only the files you chose:** Nebula reads a SQL file, a SQLite database, a key file or a Project folder only if you picked it in a dialog or opened it from your system, and forgets the ones you haven't used in 90 days.

### 2.0

After feedback from the 1.0 beta.

**Done**

- **More databases:** DuckDB and data files, ClickHouse, libSQL and Turso, and CockroachDB; Amazon Redshift as a preview. [Guide](docs/site/database/connections.md#duckdb-and-data-files)
- **Drivers from the community:** version 2 of the driver contracts, the external driver protocol and its host, and a plugin manager with a trust prompt, rollback and install from a file. [Guide](docs/site/database/drivers.md)
- **ER diagrams** of a schema, with export.
- **Visual EXPLAIN:** a plan tree and a flame view for PostgreSQL, MySQL, MariaDB, SQLite, DuckDB, CockroachDB and Redshift.
- **Server activity:** running queries and sessions, and cancelling them, for PostgreSQL, MySQL, MariaDB and CockroachDB.
- **Users and privileges** for PostgreSQL, MySQL and MariaDB, with a privileges matrix and account templates: read-only, read/write and migration users in one step.
- **Schema diff and migration scripts:** compare two schemas, review the script and apply it through safe mode. It reads every table in a few queries, so large databases compare quickly.
- **Query parameters and snippets:** values for a query's parameters, and a library of snippets.
- **Split panes:** two or more tabs side by side.
- **Charts from results,** with export.
- **AI, on your terms:** a layer for the AI provider you choose, including local models, and an assistant in the SQL editor that also explains why a query is slow. Every connection is off until you opt it in. [Guide](docs/site/guide/ai.md)
- **The MCP server** for coding agents. [Guide](docs/site/guide/mcp.md)
- **Reach more places:** tunnels through AWS SSM and Kubernetes, and sign-in with AWS IAM (RDS) and Azure Entra ID. [Guide](docs/site/database/cloud-connections.md)
- **Connect through a saved Server:** a connection's SSH goes through a Server saved once, and Settings names the connections that use each Server. [Guide](docs/site/guide/servers.md)
- **Settings and connection sync.** [Guide](docs/site/guide/sync.md)

**In progress**

- **SQL Server:** the driver is built; adding it to the app and the desktop build is under review.

**Planned**

- **More cloud sign-in:** Google Cloud SQL IAM and Redshift IAM.
- **SQL Server** sign-in with Entra ID, server activity, and users and privileges.
- **The community driver registry:** its signing keys and repository, so Nebula can list, install and update drivers from it. Installing a driver from a file works today.
- **A sample external driver in Go,** next to the Node one.

**Needs a spec**

- **Performance insights** and **maintenance actions.**
- **Finding text in every table.**
- **Transfers from one database to another.** Masked clones copy a database between environments of the same engine today. [Guide](docs/site/database/masked-clones.md)

## Comet: Run code

Run PHP against your own projects, locally, in a container or on a server, and see what it did: the values it returned, what it printed and every query it ran. Comet is built for Laravel and safe around production data.

**Done**

- **Scratchpads,** personal or shared through the Project's repository. [Guide](docs/site/code/scratchpads.md)
- **Run against** a local folder, a Docker or Laravel Sail container, a server over SSH, or the environment of a local site in Outpost. [Guide](docs/site/code/targets.md)
- **Results** as a value tree, with Dumps, Output and Queries. [Guide](docs/site/code/runs.md)
- **Laravel support:** the app boots before your code runs, with its class aliases.
- **The query lens:** badges for each query and the gutter in the editor, run levels (Read-only, Dry run and full), the Writes view and Apply after a dry run, a lint before the run, and approvals through the safety ladder. [Guide](docs/site/code/query-lens.md)
- **Explain a captured query in Nebula,** on a connection you choose. [Guide](docs/site/code/query-lens.md#which-queries-can-be-explained)
- **Open failing SQL** in Nebula, at its error. [Guide](docs/site/code/query-lens.md#open-failing-sql)
- **Run history:** every run kept, with bindings inlined into its SQL, a diff between two runs, a Markdown export and the audit trail in the Project timeline. [Guide](docs/site/code/runs.md#history)
- **Fixing data through the app:** from changes waiting in Nebula, a scratchpad that makes them through your app's code, starting as a dry run.
- **Open a row as its model:** from a row in Nebula, a scratchpad that loads it as the app's model.

**Planned**

- **Run through Lerd's containerised PHP.** Comet already skips these wrappers when it looks for PHP.

## Outpost: Local sites

Local development sites, in the spirit of Laravel Herd and Lerd, without leaving Kestrel.

**Done**

- **Sites per Project,** added from a folder, with the kind of project, its PHP and Node versions and its processes detected from its files. [Guide](docs/site/sites/adding.md)
- **PHP and Node runtimes,** the ones on your computer or managed ones Kestrel downloads, shared with Comet. [Guide](docs/site/sites/php-and-node.md)
- **Run a project in one click:** start, stop and restart, ports, live logs, checks and crash restarts. [Guide](docs/site/sites/running.md)
- **`*.localhost` addresses** through Kestrel's own router, with a health ladder and the Laravel log. [Guide](docs/site/sites/running.md)
- **The recipe** in the project file, approved once on each computer, and suggested from `composer.json`, Herd, Lerd, Sail and `.nvmrc`. [Guide](docs/site/sites/recipe.md)
- **Services** a project depends on, through Docker Compose and Sail, or native MySQL, MariaDB, PostgreSQL, Redis and Mailpit where builds exist, now including MySQL on Intel Macs and on Linux arm64. [Guide](docs/site/sites/services.md)
- **Run branch:** any branch in its own worktree, with its own database, migrated and seeded, cloned from the main site's database or restored from a snapshot. [Guide](docs/site/sites/branches.md)
- **`.test` names and HTTPS,** opt-in, with a local certificate authority and ports 80 and 443. [Guide](docs/site/sites/test-and-https.md)
- **Sharing a site** on your network with a QR code, or through Cloudflare quick tunnels, ngrok or Expose, with Cloudflare's tunnel tool downloaded on request. [Guide](docs/site/sites/sharing.md)
- **Compare with the server:** the `.env` keys and runtime versions of a site against an environment's server. [Guide](docs/site/sites/parity.md)
- **Simple mode, idle sites and worktrees you made yourself.** [Guide](docs/site/sites/simple-mode.md)
- **The request inspector:** each request with its queries, logs, exceptions, mail and queued jobs, redacted before it's stored, with a captured query explained in Nebula in one click and the requests exported. [Guide](docs/site/sites/requests.md)
- **Other tools serving the same project,** such as Herd, Valet, Lerd or DDEV, shown with their address on the site's page.

**Planned**

- **S3-compatible storage** as a service.
- **A Nebula connection made from a site's `.env`.**

## Airlock: Test & approve

Branch testing and approval for developers, QA and designers. GitHub or GitLab holds the record.

**Done**

- **Sign in to GitHub,** including GitHub Enterprise. [Guide](docs/site/review/accounts.md)
- **GitLab** merge requests, sign-in and sign-offs. [Guide](docs/site/review/gitlab.md)
- **Pull requests** of a repository, with checks before you test. [Guide](docs/site/review/pull-requests.md)
- **Run any branch locally in one click,** through Outpost, or test at a URL. [Guide](docs/site/review/testing.md#run-locally)
- **Checklists:** the team's own, the pull request's checkboxes, a built-in smoke test and custom steps. [Guide](docs/site/review/checklists.md)
- **Re-test after new commits** or a new base, and withdraw a sign-off. [Guide](docs/site/review/testing.md#new-commits)
- **Screenshots** kept as evidence, with export. [Guide](docs/site/review/evidence.md)
- **The review window:** a browser window for testing a branch site that Outpost serves, or a URL, with captures, allowed hosts and a design mock-up over the page, blended by Difference and hidden or shown with a key. [Guide](docs/site/review/review-window.md)
- **Exploratory sessions:** a charter, a timer and notes, wrapped up in one comment. [Guide](docs/site/review/exploratory.md)
- **Modes and roles:** QA, Design and Product sessions, each keeping its own steps. [Guide](docs/site/review/modes.md)
- **Findings:** file a problem from a step, with the database changes the step made, and post it as a comment or an issue.
- **Sign off:** check runs, a summary comment and approvals as pull request reviews. [Guide](docs/site/review/signing-off.md)
- **Home, the palette, notifications and links.** [Guide](docs/site/review/links.md)
- **The deploy gate:** Orbit deploys a commit only once it's approved, or every pull request since the last deploy. [Guide](docs/site/review/deploy-gate.md)

**Planned**

- **Test personas:** open the site signed in as a given user, and the base and the branch side by side.
- **Test a built image** instead of a branch.
- **Steps suggested by AI** from the pull request.

## Orbit: Servers & deploys

Servers and deploys in the spirit of Laravel Forge, from the desktop and over SSH only: there's no hosted service.

### Phase 1: Deploys: Done

- **Deploy targets:** each environment of a Project with its linked server, and read-only checks of the server that say how to fix each problem. [Guide](docs/site/deploy/targets.md)
- **The recipe in the project file:** suggested from the project, shown as a summary in the Recipe tab and changed with Edit recipe, and allowed once on each computer before its commands run on a server. [Guide](docs/site/deploy/recipe.md)
- **Zero-downtime deploys,** or a plain script that runs in place: the release is built on the server first, and its plan shows the commits and the SQL of pending migrations, destructive statements flagged, before the safety ladder lets it go live. [Guide](docs/site/deploy/deploying.md)
- **Live output, cancel, and a health check that switches back** to the last release when the new one fails it, with a server lock that keeps two deploys apart, from any computer.
- **Rollback** to any kept release, and the history from every computer in the Releases tab and the Project timeline. [Guide](docs/site/deploy/releases.md)

### Phase 2: Team deploys and server management: Done

- **Several servers per environment** with a coordinated switch. [Guide](docs/site/deploy/several-servers.md)
- **The review gate from Airlock,** migration SQL opened in Nebula, and help with a failed deploy. [Guide](docs/site/review/deploy-gate.md)
- **A write-only `.env` editor and a deploy key** created on the server. [Guide](docs/site/deploy/environment.md)
- **Deploy from your computer** when the server can't reach the git host.
- **Server management:** sites, PHP versions, TLS, services, workers, cron and the firewall, each change shown as an exact change set before it applies. [Guide](docs/site/deploy/servers.md)

### Phase 3: Provisioning: Done

- **Provisioning:** a fresh Ubuntu LTS server over SSH turned into one ready to deploy to, with SSH hardening. [Guide](docs/site/deploy/provisioning.md)

### Phase 4: After the deploy: Done

- **Smoke checks** after each deploy. [Guide](docs/site/deploy/smoke-checks.md)
- **Logs** from the server, with deploy markers. [Guide](docs/site/deploy/logs.md)
- **Push-to-deploy** from GitHub Actions. [Guide](docs/site/deploy/push-to-deploy.md)
- **Backups** of the server's databases. [Guide](docs/site/deploy/backups.md)
- **Heartbeats** that ping a monitor you choose. [Guide](docs/site/deploy/heartbeats.md)
- **A security audit** of the server, with fixes. [Guide](docs/site/deploy/audit.md)

### Next

**Done**

- **Provision from a Project's environment,** so the run shows on the Project's timeline.
- **Smoke checks and per-environment overrides** in the Recipe tab's form, not only in the project file.

**Planned**

- **Push-to-deploy** from GitLab CI, to several servers, and through a jump host.
- **Restore from a server backup,** SQLite backups, and copying backups off the server.
- **A heartbeat's last ping** in the app.
- **Migration previews** for tools other than Laravel.

**Needs a spec**

- **Create the server** through DigitalOcean or Hetzner.
- **Adopt an existing checkout** into zero-downtime releases.
- **Branch previews** on your own server.
- **A three-way drift diff,** with adopting a server's change into the repository.
- **Cost views, monitoring and alerting,** and an interactive terminal.

## Pulsar: Health & security

Your servers' health, services, logs and errors, and their pending security updates, from the desktop and over SSH only: no agent on the server, no account and no hosted service.

### Phase 1: Watch a server: In progress

- **Watch a saved Server** over SSH, installing nothing, with what the login can't read named and the exact command that fixes it. [Guide](docs/site/monitor/watching.md)
- **Health:** CPU, memory, disk and load, with charts over an hour to a month and gaps shown as gaps. [Guide](docs/site/monitor/health.md)
- **Services:** systemd units, Supervisor programs, containers and timers, with the ones that are down. [Guide](docs/site/monitor/services.md)
- **Logs** from every service, read incrementally, redacted before they're stored, searchable and live. [Guide](docs/site/monitor/logs.md)
- **Errors** grouped by what makes them the same, resolved, ignored or regressed. [Guide](docs/site/monitor/errors.md)
- **Updates:** pending security updates, the kernel, reboots and unattended upgrades, with the command to install them. [Guide](docs/site/monitor/updates.md)
- **Alerts and notifications** with quiet defaults: reminders, a summary for a first check, a limit an hour, snooze and mute. [Guide](docs/site/monitor/alerts.md)
- **Private by design:** nothing leaves your computer, and everything stays in files only you can read. [Guide](docs/site/monitor/privacy.md)

### Phase 2: Vulnerabilities, end of life and hardening: In progress

- **Known vulnerabilities** in the server's packages and in your app's Composer, npm, Python, Ruby, Go and Rust dependencies, from OSV.dev, with how each gets fixed and ignores shared through the project file. [Guide](docs/site/monitor/security.md)
- **A Project's dependencies,** checked on your computer before you deploy. [Guide](docs/site/monitor/dependencies.md)
- **End of life** for the OS release and the runtimes, judged by where each package came from: a distro's build follows the release. [Guide](docs/site/monitor/end-of-life.md)
- **Hardening checks,** each with its fix in Orbit, and the app's debug mode read on the server without its `.env` leaving it. [Guide](docs/site/monitor/hardening.md)
- **TLS certificates** nginx serves, with their renewal. [Guide](docs/site/monitor/certificates.md)
- **Opt-in data,** off by default and per computer, sending only public package names, versions and ecosystems, or nothing at all offline. [Guide](docs/site/monitor/data.md)
- **Orbit's Audit tab and Logs sub-tab** become links to Pulsar.

### Phase 3: Apply, reboot and watch while closed: Planned

- **Apply security updates** and reboot from the app, shown exactly first and under the safety ladder.
- **An opt-in watcher on the server** that keeps checking while your computer is off, with webhook and e-mail alerts.

## Release and distribution

**What 1.0 still needs** (Planned)

- **Code signing and notarisation** for macOS and Windows. The build signs when its certificates are set; they aren't yet. [How releases work](docs/release.md#secrets-and-variables)
- **Full runs on Windows and Linux.** The checks have run on macOS so far.
- **Hosting for the documentation site.** It builds and deploys to GitHub Pages from `main` once Pages is turned on.
- **Sign-in to GitHub with a code** needs Kestrel's own registered app. A token works today.
- **A public beta** before the 1.0 release. [How releases work](docs/release.md#beta)

**After 1.0**

- **AppImage, deb and rpm,** next to the installers on the releases page (Done). [Install guide](docs/site/install.md#linux)
- **Homebrew, winget, Scoop and AUR packages** (Planned): the release builds them, and publishing waits for the accounts and repositories. [Setup](docs/release.md#package-manager-setup-once)
- **A Flatpak:** running tools on the host from inside the sandbox, the desktop entry and the app metadata (Done); the Flathub listing (Planned).
- **Translations** (Planned): the language setting and the tooling are built, and every string in the interface lives in a locale file. Translations open to the community next. [Translating](docs/site/contributing/translating.md)

---

The maintainer updates this file when work merges into the development branch. To ask for a feature, [open a feature request](https://github.com/robfrancken/kestrel/issues/new/choose).

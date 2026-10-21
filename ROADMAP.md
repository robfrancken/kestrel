# Kestrel roadmap

Kestrel is a free, open-source suite of desktop developer tools for macOS, Windows and Linux. It is five applets in one app, **Nebula**, **Comet**, **Outpost**, **Airlock** and **Orbit**, that work together through **Projects**: a Project ties a code folder to its environments, databases and servers, so every applet knows what it's working on and how careful to be.

This file lays out the plan for the suite and for each applet, and says where each part stands. Read it top to bottom: first what every applet shares, then the applets in the order they ship, then what a release still needs. It lists features, not dates, and it isn't a promise: the order can change as people use Kestrel and tell us what they need.

| Status           | Meaning                                                                   |
| ---------------- | ------------------------------------------------------------------------- |
| **Done**         | Built and merged. An applet without a release yet is waiting for its own. |
| **In progress**  | Being built now.                                                          |
| **Planned**      | Designed and on the plan, not started yet.                                |
| **Needs a spec** | Agreed in principle. The design comes first.                              |

Links go to the user guide in [`docs/site`](docs/site) where a page exists.

## The suite

What every applet shares: one window, one design language, Projects and the safety rules that come with them.

**Done**

- **App shell and title bar:** one window with an applet rail, tabs that come back after a restart, and a title bar that shows where you are.
- **Command palette:** every command in one place, with shortcuts for each platform. [Guide](docs/site/guide/command-palette.md#the-command-palette)
- **Design language:** the foundations, the shell and a pass over every applet in one visual language.
- **Themes:** thirteen built-in themes on the design language's colour scale, plus custom themes and import from VS Code. [Guide](docs/site/guide/settings.md#appearance)
- **Projects and environments:** a Project links a folder to its databases and servers per environment, with a Project picker and an environment picker in the title bar, and keeps a timeline of what happened on its protected environments. [Guide](docs/site/guide/projects.md#the-project-timeline)
- **Servers:** SSH servers saved once and shared by every applet. [Guide](docs/site/guide/servers.md)
- **The safety ladder:** a rung for each kind of risky action (write, destructive, running code, deploy, provision), set per environment, with team floors from a Project's file. [Guide](docs/site/guide/safety.md)
- **Home:** your Projects, databases, servers and recent activity in one place. [Guide](docs/site/guide/home.md)
- **The egress ledger and offline guarantees:** Kestrel connects only to hosts you configured or asked for, never to a service run by the project, and lists every host it reached in **Settings → Network**. [Guide](docs/site/guide/settings.md#network)
- **Startup safety:** the safety rules are in force from the moment the app starts.

**In progress**

- **The status bar under the applet column** (proposed), instead of across the whole window.
- **A documentation refresh:** new screenshots, and a section of the user guide for each applet.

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

### 1.x

**Done**

- **Foreign-key picker:** choose a referenced row instead of typing its key. [Guide](docs/site/database/data-grid.md#pick-a-value)
- **Bulk edit:** edit several rows together. [Guide](docs/site/database/data-grid.md#edit-several-rows)
- **Vim mode** in the SQL editor. [Guide](docs/site/database/sql-editor.md#vim-mode)
- **Startup SQL and pre-connect commands.** [Guide](docs/site/database/connections.md#startup-sql)
- **SQL files on disk:** open, edit and save `.sql` files. [Guide](docs/site/database/sql-files.md)
- **A new start page.**

**In progress**

- **The grid fills its width.**

**Planned**

- **Path grants for SQL files** (next).

### 2.0: Planned

After feedback from the 1.0 beta.

- **More databases:** version 2 of the driver contracts with an external driver protocol, an external driver host and a plugin manager; drivers for SQL Server, DuckDB, ClickHouse and libSQL/Turso; profiles for Postgres-compatible databases such as CockroachDB and Redshift.
- **Understand a database:** ER diagrams, visual EXPLAIN, server activity, users and privileges, performance insights and maintenance actions.
- **Change a schema safely:** schema diff and migration scripts.
- **Work with queries:** query parameters and snippets, split panes, charts from results, and finding text in every table.
- **AI, on your terms:** a layer for the AI provider you choose, an AI assistant in the SQL editor, and an MCP server.
- **Reach more places:** connections through AWS SSM, Kubernetes and cloud IAM sign-in; settings and connection sync; transfers from one database to another.

## Comet: Run code

Run PHP against your own projects, locally, in a container or on a server, and see what it did: the values it returned, what it printed and every query it ran. Comet is built for Laravel and safe around production data.

**Done**

- **Scratchpads,** personal or shared through the Project's repository. [Guide](docs/site/code/scratchpads.md)
- **Run against** a local folder, a Docker or Laravel Sail container, or a server over SSH. [Guide](docs/site/code/targets.md)
- **Results** as a value tree, with Dumps, Output and Queries. [Guide](docs/site/code/runs.md)
- **Laravel support:** the app boots before your code runs, with its class aliases.
- **Run history.** [Guide](docs/site/code/runs.md#run-history)

**In progress**

- **The query lens core:** run levels (Read-only, Dry run and full), Apply after a dry run, lint, approvals tied to the safety ladder, inlining a query's bindings into its SQL, run history with a Markdown export, and an audit trail in the Project timeline.
- **The query lens in the mock core,** for the browser tests and `pnpm dev:web`.

**Planned**

- **The query lens in the app:** badges, the gutter, run levels, the Writes view and Apply.
- **Explain a captured query in Nebula.**
- **A view for failing SQL.**
- **History in the app.**
- **Fixing data through the app:** a workflow that runs across applets.

## Outpost: Local sites

**Needs a spec.** Next after Comet.

Local development sites, in the spirit of Laravel Herd and Lerd, without leaving Kestrel.

- **Sites per Project.**
- **PHP and Node runtimes.**
- **Services** a project depends on.
- **Run a project in one click.**

## Airlock: Test & approve

**Needs a spec.**

Branch testing and approval for developers, QA and designers.

- **Run any branch locally in one click,** through Outpost: fetch it, set up its runtimes, dependencies, `.env` and services, migrate and seed, and open its URL. Each branch gets its own databases through Nebula, and the steps live in a run recipe committed to the repository.
- **Work through checklists, then approve.**
- **GitHub holds the record:** check runs and a summary comment, with approvals as pull request reviews. Sign-in uses GitHub's device flow.
- **GitLab** later.

## Orbit: Servers & deploys

Servers and deploys in the spirit of Laravel Forge, from the desktop and over SSH only: there's no hosted service.

### Phase 1: Deploys

**Done**

- **Deploy targets:** each environment of a Project with its linked server, and read-only checks of the server that say how to fix each problem. [Guide](docs/site/deploy/targets.md)
- **The recipe in the project file:** suggested from the project, edited in the Recipe tab, and allowed once on each computer before its commands run on a server. [Guide](docs/site/deploy/recipe.md)
- **Zero-downtime deploys,** or a plain script that runs in place: the release is built on the server first, and its plan shows the commits and the SQL of pending migrations, destructive statements flagged, before the safety ladder lets it go live. [Guide](docs/site/deploy/deploying.md)
- **Live output, cancel, and a health check that switches back** to the last release when the new one fails it, with a server lock that keeps two deploys apart, from any computer.
- **Rollback** to any kept release, and the history from every computer in the Releases tab and the Project timeline. [Guide](docs/site/deploy/releases.md)

### Phase 2: Planned

- **Team deploys:** several servers per environment with a coordinated switch, a review gate from Airlock, migration SQL opened in Nebula, help with a failed deploy, a write-only `.env` editor and a deploy key created on the server.
- **Server management:** sites, PHP versions, services, workers, cron, the firewall and TLS, each change shown as an exact change set before it applies.

### Phase 3: Planned

- **Provisioning:** a fresh Ubuntu LTS server over SSH turned into one ready to deploy to.

## Release and distribution

**What 1.0 still needs** (Planned)

- **Code signing and notarisation** for macOS and Windows.
- **Full runs on Windows and Linux.** The checks have run on macOS so far.
- **Hosting for the documentation site.**
- **A public beta** before the 1.0 release. [How releases work](docs/release.md)

**After 1.0** (Planned)

- **Flatpak and AUR packages,** next to the installers on the releases page, Homebrew, winget, Scoop, AppImage, deb and rpm. [Install guide](docs/site/install.md)
- **Translations.** Every string in the interface already lives in a locale file.

---

The maintainer updates this file when work reaches `main`. To ask for a feature, [open a feature request](https://github.com/robfrancken/kestrel/issues/new/choose).

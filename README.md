<p align="center">
  <img src="packages/brand/assets/generated/icon.svg" alt="Kestrel app icon" width="128" height="128">
</p>

<h1 align="center">Kestrel</h1>

**A free, open-source database client for macOS, Windows and Linux. Every feature is free, forever.**

Kestrel starts with **Nebula**, a fast, safe desktop app for PostgreSQL, CockroachDB, MySQL, MariaDB, SQLite, libSQL / Turso, DuckDB and ClickHouse, with Amazon Redshift in preview: the first of a suite of free developer tools.

> **Status:** early development. Nothing is released yet, and the product name isn't final.

<p align="center">
  <img src="docs/site/public/screenshots/explorer-light.png" alt="A production connection open, with its tables in the object tree" width="49%">
  <img src="docs/site/public/screenshots/safety-confirm-dark.png" alt="Safe mode asking before a destructive statement runs on production, in the dark theme" width="49%">
</p>

## Features

- **Connections:** PostgreSQL, CockroachDB, MySQL, MariaDB, SQLite, libSQL / Turso, ClickHouse (including ClickHouse Cloud) and DuckDB, including Parquet, CSV and JSON files opened as tables, and Amazon Redshift in preview. Paste a connection URL, test it step by step, and colour-code connections by environment.
- **SSH built in:** one or more bastion hops, keys, agents and `~/.ssh/config`, with host-key checks.
- **Safe with production:** tag a connection as production and Kestrel asks before anything that changes data. Safe mode can make a connection read-only, in the app and in the database.
- **A fast data grid:** millions of rows, filters, sorting, inline editing with a review of the exact SQL before it runs.
- **SQL editor:** autocompletion from your schema, run the statement under the cursor, results in tabs, history and saved queries.
- **Structure:** browse and change tables, columns, indexes and foreign keys, with a preview of the DDL.
- **Import, export and backup:** CSV, JSON and SQL, plus backup and restore with each engine's own tools.
- **Bring your connections:** import them from TablePlus, DBeaver, Beekeeper Studio and Sequel Ace.
- **Keyboard first:** a command palette and shortcuts for everything, each platform with its own.

## The suite

| Applet              | What it does                                                                                                                        | Status              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| **Kestrel Nebula**  | Databases: a database client                                                                                                        | In development (v1) |
| **Kestrel Comet**   | Run code: PHP and Laravel, locally or over SSH                                                                                      | In progress         |
| **Kestrel Outpost** | Local sites: a local PHP development environment                                                                                    | Planned             |
| **Kestrel Orbit**   | Servers & deploys: provision servers and deploy apps                                                                                | Planned             |
| **Kestrel Airlock** | Test & approve: developers, QA and designers run a branch locally and approve it, with GitHub as the record                         | Planned             |
| **Kestrel Pulsar**  | Health & security: a server's health, services, logs and errors, and its pending security updates, over SSH with nothing to install | Planned             |

The [roadmap](ROADMAP.md) says what's done, in progress and planned for the suite and each applet.

## Principles

- **Free forever.** MIT licensed. No paid tier, no trial, no feature held back.
- **Local and private.** No telemetry, ever. Kestrel connects only to endpoints you configured or explicitly invoked: your databases and SSH hosts, services you sign in to (such as GitHub), cloud providers whose tokens you add, downloads you start, and the update check. It never connects to a service run by the Kestrel project. Every outbound host appears in the Network ledger (**Settings → Network**). Credentials stay in your operating system's secret store.
- **Safe.** Passwords are encrypted with your operating system's secret store and never shown again. Production gets extra care.
- **Fast.** Starts quickly and stays smooth with big tables.
- **Equal on every OS.** The same app on macOS, Windows and Linux.

## Install

Kestrel has no release yet. When it does, it will be on the [releases page](https://github.com/robfrancken/kestrel/releases) and in Homebrew, winget, Scoop, and as AppImage, deb and rpm packages. The [install guide](https://robfrancken.github.io/kestrel/install) has the details.

## Documentation

The documentation site is built from [`docs/site`](docs/site):

- [Install](https://robfrancken.github.io/kestrel/install) and [getting started](https://robfrancken.github.io/kestrel/getting-started)
- User guides for [Nebula](https://robfrancken.github.io/kestrel/database/) and [Comet](https://robfrancken.github.io/kestrel/code/), and [keyboard shortcuts](https://robfrancken.github.io/kestrel/shortcuts)
- [Switching from another app](https://robfrancken.github.io/kestrel/database/migrate/tableplus)
- [FAQ](https://robfrancken.github.io/kestrel/faq) and [troubleshooting](https://robfrancken.github.io/kestrel/troubleshooting)

## Contributing

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and the [contributor docs](https://robfrancken.github.io/kestrel/contributing/architecture). Please follow the [code of conduct](CODE_OF_CONDUCT.md), and report security problems privately as [SECURITY.md](SECURITY.md) explains.

## Licence

[MIT](LICENSE)

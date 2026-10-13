# Architecture

{brand} is an Electron app written in TypeScript, with a Vue 3 interface. This page explains how the pieces fit together. The full design lives in the maintainer's specification; this page sums up the decisions you need to know before you change code.

## Three kinds of process

```
┌──────────────────────── Main process (apps/desktop/src/main) ────────────────────────┐
│ windows · native menus · updates · secret encryption · starts and watches the core   │
└───────┬──────────────────────────────────────────────┬───────────────────────────────┘
        │ starts it, hands over ports                   │ opens windows
┌───────▼──────── Core process ────────────┐   ┌───────▼──────── Renderer (one per window) ────┐
│ @suite/core                              │◀─▶│ @suite/app (Vue 3)                            │
│ drivers · SSH tunnels · sessions         │RPC│ shell · features · grid · SQL editor · UI kit │
│ safety gate · results · app database     │   │                                               │
└──────────────────────────────────────────┘   └───────────────────────────────────────────────┘
```

- **The main process** stays thin. It opens windows, builds the native menu, encrypts and decrypts secrets with the operating system's secret store, and starts the core. It never runs SQL.
- **The core** is a separate Node process. It holds everything long-lived: open connections, SSH tunnels, query results, background jobs and the app's own SQLite database. If a driver crashes it, the windows survive and the core restarts.
- **The renderer** is the Vue app, one per window. It is sandboxed and has no Node access. It talks to the core over a typed RPC channel and never touches a database or a secret.

The renderer also runs in a plain browser against **mock-core**, an in-memory core with realistic data (`pnpm dev:web`). That is how interface work moves on without a database.

## Packages

Everything is in one pnpm workspace. Packages are named `@suite/<name>`.

| Package                                            | Runs in           | What it holds                                                                       |
| -------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------- |
| `brand`                                            | everywhere        | The product name and identity, in `brand.json`                                      |
| `contracts`                                        | everywhere        | Shared types, zod schemas, the RPC catalogue, error codes, the settings schema      |
| `rpc`                                              | everywhere        | The typed client and server over any message transport                              |
| `driver-api`                                       | core              | The driver interfaces, an in-memory fake driver and the conformance suite           |
| `driver-postgres`, `driver-mysql`, `driver-sqlite` | core              | The database drivers                                                                |
| `ssh`                                              | core              | SSH tunnels, `~/.ssh/config` and known-hosts checks                                 |
| `sql-tools`                                        | everywhere        | Statement splitting, classification and formatting                                  |
| `core`                                             | core              | The RPC server, sessions, the query runner, the safety gate, the app database, jobs |
| `mock-core`                                        | browser and tests | The whole RPC API in memory, with fixtures                                          |
| `ui-kit`                                           | renderer          | The theme, shadcn-vue components and the `Common*` wrappers                         |
| `grid`, `sql-editor`                               | renderer          | The virtualised data grid and the CodeMirror SQL editor                             |
| `app`                                              | renderer          | The shell and every feature                                                         |
| `apps/desktop`                                     | Electron          | The main process, preload, core entry and packaging                                 |

### Who may import whom

A lint rule, `suite/boundaries`, enforces these. The short version:

- `contracts` imports nothing but `zod`. Most packages import `contracts`.
- Drivers import only `driver-api`, `contracts` and `sql-tools`.
- The interface packages (`app`, `grid`, `sql-editor`, `ui-kit`) never import the core, drivers, SSH or Node built-ins.
- Applets never import each other, and features never import each other. They cooperate through command ids, shell services and data from the core.
- Outside `ui-kit`, code uses the `Common*` wrappers, never the shadcn-vue components underneath.

## Registries fill themselves

Lists that everyone would edit cause merge conflicts, so {brand} has none. Each registry is filled by file discovery (`import.meta.glob`) at build time:

| Registry          | Found in                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| Core RPC handlers | `packages/core/src/handlers/*.ts`                                                                                    |
| Drivers           | `packages/core/src/drivers/*.ts`, one file per engine                                                                |
| Mock handlers     | `packages/mock-core/src/handlers/*.ts`                                                                               |
| Applets           | `packages/app/src/applets/*/applet.ts`                                                                               |
| Features          | `packages/app/src/applets/*/features/*/feature.ts`, and `packages/app/src/features/*/feature.ts` for suite-wide ones |
| Interface text    | the `locales/en.json` next to each applet and feature                                                                |

Registering the same command, tab type or RPC method twice throws at startup, so tests catch collisions.

## Applets

{brand} is a suite of applets. Each has a permanent, plain id, and a name and descriptor that live only in `packages/brand/brand.json`, like the product name:

| Applet                | Id         | Descriptor                   | What it does                                                                                          |
| --------------------- | ---------- | ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| **{applet.database}** | `database` | {applet.database.descriptor} | The database client; the only applet so far                                                           |
| **{applet.code}**     | `code`     | {applet.code.descriptor}     | Run PHP and Laravel code locally or over SSH (planned)                                                |
| **{applet.sites}**    | `sites`    | {applet.sites.descriptor}    | A local PHP development environment (planned)                                                         |
| **{applet.deploy}**   | `deploy`   | {applet.deploy.descriptor}   | Provision servers and deploy apps (planned)                                                           |
| **{applet.review}**   | `review`   | {applet.review.descriptor}   | Developers, QA and designers run a branch locally and approve it, with GitHub as the record (planned) |

Code, saved state, settings, commands and test ids use the id. Text reads the name from `@suite/brand` (`appletName(id)`, `appletTitle(id)`, `appletFullTitle(id)`); locale strings and docs write `{applet.<id>}`, `{applet.<id>.descriptor}` and `{applet.<id>.title}`. `pnpm brand:check` fails on an applet name written anywhere else.

An applet isn't a package of its own; it's a set of folders, `src/applets/<id>/`, inside the existing packages. A new applet's RPC methods, settings and tables start with its id, such as `code.run`. The database applet's methods keep the names they had before the suite (`query.run`, `connections.list`…).

## Safety and secrets

- **Every path that runs SQL goes through the safety gate** in the core: the SQL editor, grid edits, structure changes, imports, SQL files and restores. The gate classifies each statement as a read, a write, DDL and so on, then applies the connection's safe-mode level. It can ask for confirmation or refuse anything that isn't a read. A read-only connection is also opened read-only in the database.
- **Secrets are write-only from the interface.** The renderer can save a password but never read one back. Only the main process decrypts, and the plaintext lives in the core only while a connection opens. Logs, error messages and diagnostics are scrubbed of secrets.
- **SSH host keys are checked.** An unknown key asks; a changed key always fails.

## Where data lives

The app keeps its data in one folder per user: the connections, history, saved queries, settings and encrypted secrets are in a SQLite database there, and logs go to its `logs` folder. The [FAQ](../faq.md#where-is-my-data-stored) lists the folder for each operating system. Setting `SUITE_DATA_DIR` moves it, which is what `pnpm dev` does so that each checkout keeps its own data.

## Adding an engine

Engine ids are an open string type, and the interface never switches on them. It reads each driver's capabilities and connection fields instead. A new engine is a new driver package and one file in `packages/core/src/drivers/`. [Writing a driver](./driver-guide.md) walks through it.

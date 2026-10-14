# Development setup

## What you need

- **Node.js** 22.18 or newer. Version 24 LTS is recommended; `.nvmrc` names it.
- **pnpm.** Any recent pnpm switches itself to the version pinned in `package.json`. Install it with `npm install -g pnpm`.
- **Git.**
- **Docker** with Compose 2.10 or newer, only for the database test environment. Allow about 4 GB of memory and 4 GB of disk for the images.

You don't need a C or C++ compiler.

## Get going

```sh
git clone https://github.com/robfrancken/kestrel.git
cd "$(basename https://github.com/robfrancken/kestrel)"
pnpm install
pnpm dev
```

`pnpm dev` opens the desktop app. Its data goes to `.suite-dev/` inside your checkout, so two checkouts never share state.

To work on the interface without a database, run `pnpm dev:web`. It opens the app in your browser against an in-memory core with sample connections. Add `?scenario=huge` to the address for a large schema.

## Commands

| Command                                          | What it does                                                                                              |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `pnpm install`                                   | Install dependencies                                                                                      |
| `pnpm dev`                                       | Run the desktop app; its data goes to `.suite-dev/`                                                       |
| `pnpm dev:web`                                   | Run the interface in a browser against the mock core (`?scenario=`)                                       |
| `pnpm build`                                     | Build the app into `apps/desktop/out`                                                                     |
| `pnpm package`                                   | Build an unsigned installer for this operating system into `apps/desktop/dist`                            |
| `pnpm lint`                                      | ESLint, including the `suite/boundaries` rule, and the brand check                                        |
| `pnpm format`                                    | Prettier                                                                                                  |
| `pnpm typecheck`                                 | Type checking for every package                                                                           |
| `pnpm test`                                      | Unit tests for every package                                                                              |
| `pnpm test:integration`                          | Driver conformance, SSH and core tests against the Docker test environment (run `pnpm test:env:up` first) |
| `pnpm test:contract`                             | RPC contract tests against the mock and the core                                                          |
| `pnpm test:electron` / `pnpm test:packaged`      | Launch the built or packaged app and check that the window reaches the core                               |
| `pnpm test:env:up` / `check` / `status` / `down` | Start, check, list or stop the shared Docker databases and SSH bastions                                   |
| `pnpm test:env:swap-host-key`                    | Rotate a bastion's SSH host key, to test host-key changes                                                 |
| `pnpm licenses:check`                            | Fail on production dependencies outside the licence policy                                                |
| `pnpm docs:dev` / `pnpm docs:build`              | Run or build this documentation site                                                                      |
| `pnpm docs:test`                                 | The site's tests: brand names, and the shortcuts list being up to date                                    |
| `pnpm docs:commands`                             | Regenerate the keyboard shortcuts list after changing a command                                           |
| `pnpm docs:screenshots`                          | Regenerate the screenshots on this site                                                                   |

## The test environment

`pnpm test:env:up` starts PostgreSQL, MySQL and MariaDB servers and SSH bastions in Docker, shared by every checkout on your machine. Tests create their own databases, so several checkouts can run at once. `test/env/README.md` has the details.

`pnpm test` never needs Docker. Tests that do live in a `test/integration/` folder or are named `*.integration.test.ts` or `*.conformance.test.ts`; `pnpm test:integration` runs exactly those. Pass a path to run part of it, for example `pnpm test:integration packages/driver-postgres`.

## Never write the product name

The product name isn't final, so it lives in one place: `packages/brand/brand.json`. Code reads it from `@suite/brand` (`brand.name`, or `withBrand('{!brand} Database')`), and text and docs write `{!brand}`. `pnpm lint` fails if the name appears anywhere else.

On this site, `{!brand}` becomes the name when the site is built, in text and in code alike. To show the placeholder itself, as this page does, put an exclamation mark straight after its opening brace.

## Decisions worth knowing

- **Flat `node_modules`.** pnpm runs with `nodeLinker: hoisted`, because Electron packaging expects a flat layout. The boundaries lint rule gives back the strictness pnpm's isolated layout would have.
- **Reviewed install scripts.** Only dependencies listed under `allowBuilds` in `pnpm-workspace.yaml` may run install scripts. If `pnpm install` stops with `ERR_PNPM_IGNORED_BUILDS`, add the package there, and explain why in your pull request.
- **One-day release age.** pnpm refuses versions published less than a day ago. Add dependencies with a range such as `pnpm add 'pkg@^3'`.
- **Native modules.** `better-sqlite3` ships prebuilt binaries that load in both Node and Electron, so there's no rebuild step. Talk to the maintainer before adding a native dependency without them.
- **Electron's binary** comes from the root `postinstall`. If you delete `node_modules/electron/dist`, run `pnpm install --force` to get it back.
- **`ELECTRON_RUN_AS_NODE`.** Editors built on Electron often set it, which makes Electron start as plain Node. `pnpm dev` and the app tests remove it; unset it if you start Electron another way.
- **Licences.** Runtime dependencies must use a permissive licence that works with MIT: MIT, Apache-2.0, BSD, ISC, 0BSD, CC0, Unlicense or BlueOak. No GPL, LGPL or AGPL at runtime.

## When something goes wrong

- **Electron exits at once on Ubuntu 24.04 or later, with a sandbox error.** AppArmor blocks unprivileged user namespaces. Run `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`.
- **A test-environment port is busy** (54314–54318, 33080–33118 or 22022). Stop whatever uses it, then run `pnpm test:env:up` again.
- **`pnpm test:env:up` waits for a lock.** Another checkout is setting up the environment. If none is, delete `~/.suite-test-env/.lock`.
- **`pnpm install` fails with no network and no cached Electron.** Point `ELECTRON_MIRROR` at a mirror you can reach, then install again.

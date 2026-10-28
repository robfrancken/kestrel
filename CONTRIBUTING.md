# Contributing to Kestrel

Thanks for helping build a free database client for everyone. This page covers setup and day-to-day work.

The contributor docs on the documentation site go further (their source is in [`docs/site/contributing`](docs/site/contributing)):

- [Architecture](https://robfrancken.github.io/kestrel/contributing/architecture): processes, packages, import rules and registries.
- [Development setup](https://robfrancken.github.io/kestrel/contributing/setup): every command, explained.
- [Work packages](https://robfrancken.github.io/kestrel/contributing/work-packages): how work is split, and the Definition of Done.
- [Writing a feature](https://robfrancken.github.io/kestrel/contributing/writing-a-feature): `defineFeature`, `Common*` components, locales and test ids.
- [Writing a driver](https://robfrancken.github.io/kestrel/contributing/driver-guide): the driver API and the conformance suite.
- [Translating](https://robfrancken.github.io/kestrel/contributing/translating): Weblate, placeholders, plural forms, safety text and `pnpm locales:check`.
- [Releases](https://robfrancken.github.io/kestrel/contributing/release).

Found a bug? Use the bug report form, and paste the output of **Settings → Privacy and diagnostics → Copy diagnostics**. Security problems go through [SECURITY.md](SECURITY.md), never a public issue.

## Translations

Kestrel's interface is written in English, and the community translates it on Weblate, with no code to write. The Kestrel project on Weblate is being set up, and translations open once it exists; to ask for a language, open a feature request. In the repository, edit only `en.json` files: every other `locales/<lang>.json` comes from a Weblate pull request, so a fix to one goes into Weblate, or its next push undoes it. The [translating page](https://robfrancken.github.io/kestrel/contributing/translating) covers placeholders, plural forms, safety text, trying a translation in a development build, and `pnpm locales:check`, the lint every translation passes.

## Prerequisites

- Node.js 22.18 or newer (24 LTS recommended; see `.nvmrc`).
- pnpm. Any recent pnpm switches itself to the version pinned in `package.json`. Install it with `npm install -g pnpm`.
- Docker with Compose v2.10 or newer, for the database test environment (`pnpm test:env:*`). Allow about 4 GB of RAM and 4 GB of disk for images.
- Git.

No C or C++ toolchain is needed; see "Native modules" below.

## Setup

```bash
pnpm install
pnpm dev
```

`pnpm dev` opens the desktop app. Its data goes to `.suite-dev/` in your checkout, so several checkouts (for example Superset worktrees) never share state.

## Commands

See the table in [AGENTS.md](AGENTS.md#commands).

### Cached checks

`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:contract`, `pnpm test:web` and `pnpm build` run through [Turborepo](https://turborepo.dev), one task per package (`scripts/turbo.mjs` starts it). A task whose inputs haven't changed since a passing run replays that run's output instead of running again, so a second run of an unchanged branch takes seconds. A failed task is never cached. The inputs are listed in `turbo.json`: the package's own files, the files of every package it imports, the root configs it reads (`tsconfig.base.json`, `eslint.config.js` and `tools/eslint-plugin`, `vitest.config.ts`, `playwright.config.ts`, `pnpm-lock.yaml`…) and the environment variables that can change a result (`CI`, `LANG`, `TZ`, `NODE_OPTIONS`, `SUITE_*` except `SUITE_CHECK_JOBS`, and the Node and pnpm versions). Turbo runs each task with only the variables `turbo.json` lists (and basics such as `PATH` and `HOME`), so a test can't quietly depend on another one. The parts of a check that read the whole repository (`lint:root`, `brand:check`, `duplication:check`, `typecheck:root`, `test:root`, `test:contract:root`) rerun after any change. **When a test or script starts reading a file outside its package, add that file to its task's `inputs` in `turbo.json`**, or the cache can replay a pass the change would have broken.

Checks that depend on anything outside the repository always run in full: `pnpm test:e2e`, `test:integration`, `test:electron`, `test:packaged`, `test:egress`, `licenses:check`, `deps:audit` and `test:env:*`.

To run everything again, ignoring the cache, add `--force` (`pnpm test --force`), or set `TURBO_FORCE=true` for a command that runs several checks. Do that after installing or removing a tool some tests skip without (`php`, or the fixtures from `pnpm code:fixtures`), after changing something outside the repository a test reads, or whenever a result looks stale. To run part of the unit tests, use Vitest directly: `pnpm test:unit <path>` runs `vitest run` uncached.

The cache is local: no remote cache, no account, telemetry and update checks off. With no `cacheDir` set, turbo keeps it in `.turbo/cache` of the repository's main checkout, shared by all of its git worktrees (Superset workspaces included), and evicts entries older than 14 days or beyond 5 GB at the start of a run. Most entries are a task's log, a few kilobytes; a `pnpm build` entry holds `apps/desktop/out`. To clear it, delete `.turbo/cache` in the main checkout.

### Low-memory machines

The checks run in parallel: `pnpm test` (one package at a time) and `pnpm test:integration` start about one Vitest worker per CPU core, `pnpm lint` and `pnpm typecheck` check four packages at once, `pnpm test:web` runs one package's browser suite at a time (the app's runs three browsers, and the timing tests run alone after it) and `pnpm test:e2e` runs two copies of the app. Next to Docker and an editor, that can exhaust a 16 GB machine. `SUITE_CHECK_JOBS` caps all of them, trading speed for memory:

```bash
SUITE_CHECK_JOBS=2 pnpm test
```

It works the same for `pnpm lint`, `pnpm typecheck`, `pnpm test:web`, `pnpm test:integration` and `pnpm test:e2e` (in PowerShell, run `$env:SUITE_CHECK_JOBS = 2` first). Unset, each tool keeps its own default; anything but a whole number of 1 or more stops the check with an error.

## How the repository is organised

- `apps/desktop`: the Electron app (main process, preload, core utility-process entry, renderer entry, packaging).
- `packages/*`: the workspace packages described in spec 01 §3. They export TypeScript source, which electron-vite, Vite and Vitest compile.
- `tools/eslint-plugin`: the `suite/boundaries` rule, which enforces which package may import which (spec 01 §3.1), and `suite/no-deep-relative` (see "Import paths" below). **When you add a package, add it to `tools/eslint-plugin/src/policy.js`.**
- `test/env`: the shared Docker test environment (see [test/env/README.md](test/env/README.md)).
- `scripts`: repository scripts.

## Decisions worth knowing

- **Product and applet names live in `packages/brand/brand.json`,** because they aren't final. Code reads them from `@suite/brand`, and locale strings and the documentation site write placeholders that the app and the site build fill in (AGENTS.md has the rule), so `pnpm lint` fails on a name written anywhere else. The files people read on GitHub, such as this one, the READMEs, SECURITY.md and the issue templates, use the real names instead; `BRAND_READER_FILES` in `scripts/brand.mjs` lists them. After changing `brand.json`, run `pnpm brand:rename` to rewrite them (`--dry-run` shows the changes first; add `--from <the old brand.json>` if the change is already committed). Always run it after editing `brand.json`: `pnpm brand:check` notices a renamed product, but not a renamed applet.
- **Hoisted `node_modules`.** `pnpm-workspace.yaml` sets `nodeLinker: hoisted` because Electron packaging expects a flat `node_modules`. The boundaries lint rule replaces the strictness pnpm's isolated layout would give.
- **Import paths.** Inside a package, an import stays relative when its target is in the same folder or a sibling (`./x`, `../x`). One that would climb two or more folders uses the package's own prefix instead, `#<pkg>/` (`#app/shell/types` for `packages/app/src/shell/types`), so moving a folder doesn't break the imports that climb out of it. Other packages are imported by name (`@suite/<pkg>`), never through their prefix. A prefix is defined twice: in the package's `package.json` `"imports"` (`"#app/*": "./src/*"`, which Vite, Vitest and electron-vite read) and in `tsconfig.base.json` `paths` (TypeScript adds no extensions to subpath-import targets); `tools/eslint-plugin/test/aliases.test.js` keeps the two in sync, and the lint rule says what to add when a package needs a prefix it doesn't have yet. `suite/no-deep-relative` reports deep relative imports and `pnpm lint:fix` rewrites them, so run it after merging main. (`pnpm lint --fix` doesn't: pnpm passes `--fix` to turbo, which rejects it.)
- **Reviewed install scripts.** Only dependencies listed under `allowBuilds` in `pnpm-workspace.yaml` may run install scripts. If `pnpm install` stops with `ERR_PNPM_IGNORED_BUILDS`, add the package there with `false`, or with `true` if it genuinely must build, and explain why in your PR.
- **Supply-chain policy.** `pnpm-workspace.yaml` only lets pnpm install versions at least 48 hours old, refuses trust downgrades and blocks git or tarball subdependencies. See [Adding or updating dependencies](#adding-or-updating-dependencies).
- **Native modules.** `better-sqlite3` ships N-API prebuilds that load in both Node (tests) and Electron (the app), so there is no rebuild step. A native dependency without N-API prebuilds would need rebuilding for Electron's ABI (`@electron/rebuild`), and its tests would have to run under Electron. Discuss it with the maintainer before adding one.
- **Docker-dependent tests stay out of `pnpm test`.** `pnpm test` (and the CI `unit` job, which runs on Linux, macOS and Windows) must work without Docker. Put a test that needs the shared Docker environment (`pnpm test:env:*`) — driver conformance, SSH integration, core integration — in a `test/integration/` directory, or name the file `*.integration.test.ts` or `*.conformance.test.ts`; `vitest.config.ts` excludes all three from the `packages/*` projects. `pnpm test:integration` runs exactly those (after `pnpm test:env:up`); pass a path to run part of it, for example `pnpm test:integration packages/driver-postgres`.
- **Duplication and security gates in `pnpm lint`.** `scripts/check-duplication.mjs` runs jscpd over the shipped TypeScript and Vue (`packages/*/src`, `apps/*/src`, without tests, fixtures and generated code) and fails above `THRESHOLD` in `scripts/duplication.mjs`. Fix a new copy by sharing the code; if it is duplicated on purpose (for example, the mock core mirroring the core it may not import), record the folders and the reason there. Lower the threshold as duplication goes; never raise it to pass. ESLint also runs eslint-plugin-security's recommended rules (the noise-only ones are off in `eslint.config.js`, each with its reason), `suite/no-shell-string` (no shell, SSH or `sh -c` command built with a template literal or `+`: pass values as argv, or quote each with `shellQuote`), `suite/no-raw-open-external` (links open only through `openExternalUrl` in `apps/desktop/src/main/open-external.ts`, which allows `https:` and `mailto:`) and `vue/no-v-html`.
- **Every outbound connection goes through the egress gate.** Shipped code opens sockets and makes requests only through `@suite/egress` (suite principles §3.2), and `suite/no-raw-network` reports raw `net`, `tls`, `http`, `https`, `http2`, `dgram`, `undici`, Electron's `net` and global `fetch`, `WebSocket` or `EventSource` anywhere else. `pnpm test:egress` runs the contract suite with Node's networking patched to record every destination, and fails a file that reached a host the ledger doesn't list (see [test/egress/README.md](test/egress/README.md)).
- **Each `packages/*` folder is an inline Vitest project.** `vitest.config.ts` declares one inline project per folder in `packages/`, named after the folder, instead of a bare glob entry (`'packages/*'`). That is what lets the root config exclude the Docker-dependent tests above: a glob entry resolves to zero-config projects that inherit nothing from the root, so only an inline project can carry that `exclude`. Each package's `test` script runs its own project (`vitest run --root ../.. --project <name>`), which is how `pnpm test` caches one package at a time. The trade-off is that a per-package `vitest.config.ts` is **not** picked up automatically. A package that needs its own Vitest setup (for example a UI package needing `happy-dom` and the Vue plugin) is listed in `UI_PACKAGES` and gets its own entry in the root `vitest.config.ts` `projects` array instead. A new package needs `typecheck`, `lint` and `test` scripts like its neighbours'; `scripts/__tests__/turbo.test.mjs` fails until it has them. The root `vitest.config.ts` has no owner in the work plan's ownership map, so changing it needs the maintainer's say-so.
- **`ELECTRON_RUN_AS_NODE`.** Editors and tools built on Electron (VS Code, Superset) often export `ELECTRON_RUN_AS_NODE=1`, which makes Electron start as plain Node. `pnpm dev` and the app tests remove it. If you launch Electron some other way, unset it first.
- **Exact Electron version.** `apps/desktop/package.json` pins Electron exactly, because electron-builder needs an exact version. Upgrade it with `pnpm --filter @suite/desktop add -D --save-exact 'electron@^<major>'`.
- **Electron's binary comes from a root `postinstall`.** Electron 44 ships no install script of its own — it exposes an `install-electron` bin instead — so the root `package.json` runs it via `"postinstall": "install-electron"`. Without that, a plain `pnpm install` would leave no Electron binary behind, and `pnpm dev`, `pnpm test:electron` and `pnpm package` would all fail. If you hand-delete `node_modules/electron/dist` to force a clean re-download, a plain `pnpm install` will **not** bring it back: when pnpm finds the lockfile already up to date it takes a fast path that skips lifecycle scripts. Run `pnpm install --force` or `pnpm run postinstall` to restore the binary.

## Adding or updating dependencies

To guard against supply-chain attacks (a hijacked maintainer account publishing a malicious release), `pnpm-workspace.yaml` sets three policies:

- **48-hour release age** (`minimumReleaseAge: 2880`). pnpm only installs versions published at least 48 hours ago; most malicious releases are found and unpublished well within that window. A version that is too new fails with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` (or `ERR_PNPM_NO_MATURE_MATCHING_VERSION` for a range nothing old enough satisfies). Add dependencies with a range such as `pnpm add 'pkg@^3'`, and pnpm picks the newest eligible version. In an interactive terminal pnpm may offer to approve the too-new version, which writes it to `minimumReleaseAgeExclude`: decline. If you need a release from the last two days, wait. Quote `workspace:*` specs in zsh.
- **No trust downgrades** (`trustPolicy: no-downgrade`). pnpm fails with `ERR_PNPM_TRUST_DOWNGRADE` when a version carries weaker publish evidence (provenance, trusted publishing) than earlier versions of the same package, a sign it may have been published with a stolen token. For a range, pnpm picks the newest version that is not a downgrade. Known, reviewed false positives are listed in `trustPolicyExclude`, each with its reason.
- **No exotic subdependencies** (`blockExoticSubdeps: true`). Transitive dependencies must come from the registry, not from git repositories or tarball URLs.

**Known vulnerabilities.** `pnpm deps:audit` (`pnpm audit --prod --audit-level high`) fails when a production dependency has a known high or critical advisory. It asks the npm registry, so it stays out of `pnpm lint`, which runs offline. Run it with `pnpm licenses:check` after adding or updating a dependency. Fix a finding by updating to a patched version; if none is 48 hours old yet, see Exclusions below.

**Exclusions.** `minimumReleaseAgeExclude` is empty and stays that way except for urgent security fixes: a patched version you must install before it is 48 hours old. Never add an entry (to it or to `trustPolicyExclude`) without the maintainer's OK. To request one, open an issue or say so in your PR, naming the exact `package@version`, the advisory it fixes and why it cannot wait. Each approved entry gets a comment with the reason and the date it was added, and is removed once the version is older than 48 hours.

## Troubleshooting

- **Electron exits immediately on Ubuntu 24.04+ with a sandbox error.** AppArmor restricts unprivileged user namespaces. Run `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` (CI does this).
- **A test-environment port is busy** (54314–54318, 33080–33118 or 22022). Stop whatever uses it, then run `pnpm test:env:up` again.
- **`pnpm test:env:up` waits for a lock.** Another worktree is setting up the environment. If none is, delete `~/.suite-test-env/.lock`.
- **`pnpm install` fails outright with a cold Electron cache and no network.** Electron 44's `install.js` has no `ELECTRON_SKIP_BINARY_DOWNLOAD` escape hatch, so on a restricted network it cannot silently skip the download the way older Electron versions could. Point `ELECTRON_MIRROR` at a reachable mirror before installing.

## Working on a work package

Kestrel is built in work packages (spec 05). Read the spec README, then 00–04, then your work package's file, and stay inside the paths it owns. The Definition of Done is in spec 04 §8, and the [work packages page](https://robfrancken.github.io/kestrel/contributing/work-packages) sums it up; the pull request template has it as a checklist.

## Review skills

Two checklists in `.claude/skills/` cover what lint can't see. Coding agents load them on their own, and they're plain Markdown, so read them before you open a PR too:

- [`designing-solid-dry`](.claude/skills/designing-solid-dry/SKILL.md): where shared code goes without one feature importing another, when not to abstract, and keeping handlers thin and dependencies injected.
- [`reviewing-for-security`](.claude/skills/reviewing-for-security/SKILL.md): IPC and Electron settings, SQL through the safety gate, shell and SSH quoting, paths, untrusted files, secrets, and the 48-hour rule for new dependency versions.

## Commits and pull requests

- Use Conventional Commits for commit messages and PR titles, for example `feat(grid): column pinning`.
- A PR merges when CI is green and the maintainer has reviewed it.
- Added or changed a command or its default keys? Run `pnpm docs:commands` and commit the result, or `pnpm docs:test` fails.

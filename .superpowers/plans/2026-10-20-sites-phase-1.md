# Local sites (`sites`) — Phase 1 implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Write each task's tests first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** WP 13.1 (contract) is open as its own PR; WP 13.2 is built on a local branch and pushed once 13.1 merges (Superset task ROB-144). WPs 13.3 and 13.5 are for the next workers.

**Goal:** Phase 1 of the local sites spec, the "testable" slice (SITES-1 … SITES-7): open a Laravel or plain PHP Project, press Start, and within 5 s (warm) the site answers at `http://127.0.0.1:<port>` with its logs streaming in the app. Quitting {brand} leaves nothing running. The branch-run seam (`sites.branches.*`, the `sites.runBranch` hand-off) is frozen in the contract and answered by the mock, so `review` (14.7) can build against it now.

**Spec:** `docs/superpowers/specs/2026-10-20-sites-applet-design.md`, with its coordinator approval (2026-10-20). Read with the review spec's §3.4 and its decision list (the `pullRequest` addition), `02-contracts.md` §5 and §12, and the run-code design §10.

**Tech stack:** TypeScript, zod 4, Vitest, the contract harness (`test/contract/_harness`), Playwright (browser specs against the mock). No new dependencies in Phase 1.

---

## 1. Work packages and order

| WP | Title | Depends on | Runs in parallel with |
|---|---|---|---|
| **13.1** | Contracts, mock and contract cases (this plan folds 13.4 in, see §2) | — | — |
| **13.2** | Shared runtimes: PHP and Node discovery, wrappers, constraints, child env, site-target registry | 13.1 | 13.3, 13.5 |
| **13.3** | Core: detection, supervisor, ports, logs, store, handlers | 13.1; wires 13.2's API (§4.3) | 13.2, 13.5 |
| **13.5** | Applet UI, browser spec, e2e spec, main's loopback `http:` allow-list | 13.1 (its mock); 13.3 for the e2e | 13.2, 13.3 |

After 13.1 merges, three workers run 13.2, 13.3 and 13.5 at once. 13.3 codes against 13.2's exported interface (§4.2). If 13.3 is ready first, it imports the interface from the 13.2 branch's file list but merges after 13.2. The coordinator merges 13.2 before 13.3.

## 2. Builder's choices

The spec made the design calls. Where it left a choice, these are the calls made here:

1. **13.4 is folded into 13.1.** The Phase 1 brief puts "the mock implementation with fixtures" and the contract cases in the contract PR. That unblocks 13.5 (UI against the mock) and `review`'s 14.7 at the same moment. The spec's 13.4 row has nothing left; its paths (`packages/mock-core/src/applets/sites/**`, `test/contract/sites.contract.ts`) are now 13.1's. 13.3 removes the `mockOnly` options in the contract file as its handlers land.
2. **`sites.checks { siteId } → SiteCheck[]`** (beyond spec §4.2). SITES-6 needs checks, and the spec's `Site` has no field for them. Probing a database port on every `sites.get` would be wasteful, so checks are a method. `SiteCheck` is `{ id, process, state: ok|warning|problem|skipped, problem, values }`. Ids, in order: `folder`, `php`, `node`, `vendor`, `nodeModules`, `env`, `appUrl`, `database`, `port` (once per port-taking process). Phase 2's health ladder adds ids and actions.
3. **Log lines carry `offset`, not `at`** (beyond spec §4.2). The child writes the log file itself, so the core can't know when each line was written. A byte offset is a stable key for the virtualised view and the `before` of the next page. Offsets count through `<process>.log.1` then `<process>.log`; a rotation or a clear renumbers them.
4. **`sites.log` gains `reset: boolean`**: the log was rotated or cleared since the window's last event, so it re-reads from the end. `SiteLogPage.rotated` means older output was rotated away.
5. **Node's `source` and `wrapper` are enums** (`NODE_SOURCES`, `RUNTIME_WRAPPERS`), not free strings, so the UI can label them.
6. **Slugs are DNS labels**: `[a-z0-9]`, inner hyphens, at most 40 characters. The spec's `[a-z0-9-]{1,40}` allowed a leading or trailing hyphen, which no host name accepts.
7. **Branch plans**: a `fork` warning and `BranchPlan.pullRequest` (the review spec's ask). Step ids are `BRANCH_STEPS` plus `setup.<n>` / `build.<n>`; `title` is the core's description, shown when the UI has no label for an id.
8. **Hand-offs**: every `sites.*` catalogue entry loses `provisional`. `sites.openSite` (workflow 7, linkable, target `sites/site`, `targetId` = a site id, main or branch) and `sites.resetBranchDatabase` (workflow 7, `payload.siteId`, never from a link: destructive) are added. `sites.runBranch` takes `{ branch, remoteRef?, pullRequest? }`; branch names and refs refuse a leading `-`, whitespace and control characters.
9. **`APPLET_IDS`** is `['database', 'code', 'sites']`. Rail order is fixed (coordinator, 2026-10-20): database 1, code 2, sites 3, review 4, deploy 5. Whichever of the `sites`, `review` and `deploy` contract PRs merges later keeps that order in the list.
10. **The mock picks a branch run's failure from the branch name**: a branch named `fail-<step>` (for example `fail-migrate`) fails at that step, so `review`'s browser specs can show both outcomes without a mock switch.
11. **The mock's `?scenario=sites`** adds the spec's fixtures on top of `projects` (§3.3 below). Every other scenario has no sites and a plain runtime list, so existing specs are unchanged.
12. **Review fixes on #143 (2026-10-21):** branch names follow git's `check-ref-format` rules, and `remoteRef` is only `refs/pull/<n>/head` or `refs/heads/<name>` (`isRefName`, `RemoteRefSchema`); `sites.branches.progress` carries `siteId`; pull-request authors may be bots (`dependabot[bot]`); log events and pages are capped in UTF-8 bytes and lines; lists, records and values are capped; a masked `.env` row has `from` and `to` null, and secret-looking keys and URLs with a password are always masked (`hasUrlCredentials`); `SiteBranch.run` keeps the last run (`running`, `done`, `failed`, `cancelled`), and a failed create run keeps its site. **For 13.7:** `sites.branches.cancel` answers `NOT_FOUND` to any window other than the one that applied the plan (the mock does); `progress.detail` is written by the core, never raw tool output, with URL credentials redacted.

## 3. WP 13.1 — contracts, mock and contract cases

**Branch:** `contracts/sites-phase-1` from `origin/dev`. **Version:** `CONTRACT_VERSION` 2.12.0 → 2.13.0, additive.

### 3.1 Contracts (`packages/contracts/src/applets/sites/`)

- [ ] `sites.ts`: `SiteKind`, `ProcessKey` (`PROCESS_KEY_PATTERN`), `ProcessState`, `SiteState`, `SiteProblem`, `RuntimeWrapper`, `PhpSource`, `NodeSource`, `PhpRuntime`, `NodeRuntime`, `PackageManager`, `SiteProcess`, `SiteProcessRuntime`, `SiteRuntime`, `SiteBranch`, `Site`, `SiteDetection`, `SiteCheck`, `SitesReason` (+ `SitesReasonDataSchema`); bounds `MAX_ARGV_TOKENS` (64), `MAX_ARGV_TOKEN_LENGTH` (4,096), `MAX_SITE_PROCESSES` (32); `SiteArgvSchema` (no NUL), `SiteSlugSchema`.
- [ ] `logs.ts`: `SiteLogLine`, `SiteLogPage`, the page and event caps.
- [ ] `branches.ts`: `BranchPullRequest`, `BranchPlanRequest`, `BranchPlan`, `BranchPlanStep`, `BRANCH_STEPS`, `BRANCH_WARNINGS`, `BranchNameSchema`.
- [ ] `methods.ts`: `SITES_METHODS`, 19 methods (impl `13.3`; `sites.branches.*` `13.7`); `SitePatchSchema`, `SiteProcessPatchesSchema`.
- [ ] `events.ts`: `SITES_EVENTS`: `sites.changed`, `sites.state` (broadcast); `sites.log`, `sites.branches.progress`, `sites.branches.finished` (origin).
- [ ] Shared files: `applets.ts` (`APPLET_IDS`, `APPLET_NAMESPACES`), `methods.ts`, `events.ts`, `index.ts`, `settings.ts` (`sites.basePort` 8200 in 1024–64,000, `sites.stopOnQuit` true, `sites.autoRestart` true), `handoffs.ts`, `version.ts`.
- [ ] Tests: `applets/sites/__tests__/sites.test.ts` (process keys, slugs, argv bounds, patches, log caps, branch names, plan kinds, the base port); zod parity lines in `__tests__/types.test.ts`; `catalog.test.ts` (175 methods, events and routing); `settings.test.ts` (55 keys); `handoffs.test.ts` and `handoff-samples.ts`; `applets.test.ts`; `packages/rpc/src/__tests__/typed.test.ts` (the event union).
- [ ] `packages/app/src/features/settings/__tests__/coverage.test.ts`: `ALLOWED_GAPS` for the three `sites.*` keys until 13.5 builds the section (the precedent of WP 4.1's keys).

### 3.2 Core stubs (`packages/core/src/applets/sites/handlers/`)

- [ ] `sites.ts` (list, get, detect, create, update, remove, runtimes, checks), `run.ts` (start, restart, stop), `logs.ts` (logs.*): `pendingHandlers('13.3', …)`. `branches.ts`: `pendingHandlers('13.7', …)`. A v1 core given these calls answers `UNSUPPORTED`.
- [ ] `packages/core/test/handlers.test.ts`: the sites files, the file count (45), and a case that every `sites.*` method rejects `UNSUPPORTED` naming its WP.

### 3.3 Mock (`packages/mock-core/src/applets/sites/`)

- [ ] `state.ts` (applet set-up): the persisted `sites` slice (records only; runtime state starts stopped on reload, except what the scenario seeds), seeded by `?scenario=sites`.
- [ ] Handlers in the same four files as the core. Behaviour:
  - `detect`: fake folders by root path: `/Users/dev/Code/shop` (Laravel, Vite, `QUEUE_CONNECTION=redis`), `/Users/dev/Code/blog` (plain PHP, `public/`), `/Users/dev/Code/api` (Laravel without `vendor/`); any other path is an empty folder (`unknown`).
  - `create` / `update` / `remove`: as the spec says, with `sites/site` links (`linkTarget` learns the kind) and `sites.changed`.
  - `start` / `restart` / `stop`: `starting` → `running` after the scenario's step delay, ports from `sites.basePort` up, `sites.state` broadcasts; a crash-looping fixture ends `crashed` with `crashLoop` and its last lines in the log.
  - `logs.*`: in-memory lines per process; a running site appends a request line every 500 ms to the windows that follow it; follows end when their window goes away (`lifecycle.released`) and timers stop on close.
  - `runtimes`: Homebrew PHP 8.4, MacPorts PHP 8.3 and Lerd's wrapper (unusable) in `?scenario=sites`; one Homebrew PHP otherwise; Node 22 from PATH.
  - `checks`: from the fake folder and the runtime.
  - `branches.plan` / `apply` / `cancel` / `get`: a canned plan per kind, `planId` the SHA-256 of its canonical JSON, the `fork` warning for a fork's pull request, progress per step, then a branch site under its main site; `fail-<step>` fails at that step; cancel ends the run `cancelled`.
- [ ] `fixtures/scenarios.ts`: the `sites` scenario (`projects` on, plus `sites: true`).
- [ ] `test/catalog.test.ts` (sites handler files) and `test/every-method.test.ts` (every `sites.*` method once); `test/sites/*.test.ts` for the behaviour above.

### 3.4 Contract cases (`test/contract/sites.contract.ts`)

Every case is `mockOnly: '13.3'` (branch cases `'13.7'`); 13.3 removes the option per case as it lands. Cases that start a process are tagged `coreNeeds: 'php'`.
- [ ] list, get, `NOT_FOUND`; detect on a temp folder (`unknown`); create, update, remove with `sites.changed`.
- [ ] start → `sites.state` `starting` → `running` → stop; restart; one process only.
- [ ] logs read (paging with `before`), follow (a second window doesn't get the first window's lines), unfollow, clear.
- [ ] runtimes (every PHP runtime has a version and a source; a wrapper is never usable); checks (ids in order).
- [ ] branches: plan (create, resetDatabase, remove), apply → progress → finished → `branches.get` finds the branch site; `PREVIEW_REQUIRED` for an unknown plan id; cancel; a fork's plan warns `fork`.

### 3.5 Done

- [ ] `pnpm test:unit` on the files above; the contract file against the mock (`SUITE_CONTRACT_TARGETS=mock`); the full checks run on dev.
- [ ] PR body: the 02 §5 paragraph and the reviewing-for-security answers.

## 4. WP 13.2 — shared runtimes (`packages/core/src/runtimes/**`)

**Branch:** `wp/13.2-shared-runtimes`, from the contract branch locally, rebased onto `origin/dev` once 13.1 merges. **May touch:** `packages/core/src/applets/code/{php,detect}.ts`, `runners/local.ts` and their tests (imports only; `code`'s behaviour unchanged).

### 4.1 Files

| File | What it holds |
|---|---|
| `runtimes/php.ts` | Moved from `applets/code/php.ts`, unchanged: `PhpBinary`, `PhpSearch`, `phpCandidates`, `phpVersion`, `findPhp`, `phpVersionId`. New: `phpRuntimes(search, run)`: every candidate of §3.2 with its version, source and wrapper |
| `runtimes/candidates.ts` | The per-OS candidate lists of §3.2 (PATH, Herd, Homebrew and its kegs, MacPorts' versioned names, `/usr/bin/php`, distro names, Scoop, Laragon, XAMPP), each with its `PhpSource`; the same for Node (PATH, mise, nvm, fnm, Volta, Homebrew, `%ProgramFiles%\nodejs`, nvm-windows, Scoop) |
| `runtimes/wrappers.ts` | `classifyScript(path, fs)`: a `#!` script or `.bat`/`.cmd` whose body runs `lerd php`, `sail`, `docker` or `podman` → `wrapper`; Herd's `php` / `php.bat` shims → the binary they pick (usable) |
| `runtimes/constraints.ts` | A Composer constraint matcher on major.minor: `^8.2`, `~8.2.0`, `>=8.1 <8.4`, `8.2.*`, `||`, plain versions; `pickRuntime(runtimes, constraint)` → `{ runtime, problem: 'phpMismatch' \| null, closest }`; the same for Node's semver ranges (`.nvmrc`, `.node-version`, `engines.node`) |
| `runtimes/node.ts` | `nodeRuntimes(search, run)`, `nodeVersion(binary)`, `packageManagerOf(files)` from the lockfile (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock[b]`) |
| `runtimes/env.ts` | `childEnv` moved from `runners/local.ts` (minus `ELECTRON_*` and `SUITE_*`), plus `withRuntimePath(env, folders)`: the chosen PHP's and Node's folders first on PATH |
| `runtimes/cache.ts` | Discovery cached for the core's lifetime; `refresh` clears it |
| `runtimes/site-targets.ts` | The registry `code` asks for a site's `{ php, cwd, env }` by site id or `{ projectId, environmentKey }`; `sites` registers a resolver at start-up (13.3); null without one |
| `runtimes/index.ts` | The public surface 13.3 and `code` import |

### 4.2 Interface 13.3 codes against

```ts
export function discoverRuntimes(options?: { refresh?: boolean }): Promise<{ php: PhpRuntime[]; node: NodeRuntime[] }>;
export function pickPhp(runtimes: PhpRuntime[], constraint: string | null): RuntimePick<PhpRuntime>;
export function pickNode(runtimes: NodeRuntime[], constraint: string | null): RuntimePick<NodeRuntime>;
export interface RuntimePick<R> { runtime: R | null; problem: 'phpNotFound' | 'phpMismatch' | 'phpWrapper' | 'nodeNotFound' | null; closest: R | null }
export function packageManagerOf(fileNames: readonly string[]): PackageManager | null;
export function childEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function withRuntimePath(env: NodeJS.ProcessEnv, binaries: readonly string[], platform?: NodeJS.Platform): NodeJS.ProcessEnv;
export function registerSiteTargets(resolver: SiteTargetResolver): () => void;
export function resolveSiteTarget(query: { siteId: string } | { projectId: string; environmentKey: string }): Promise<SiteTarget | null>;
```

### 4.3 Tests (write first)

- [ ] `packages/core/test/runtimes/candidates.test.ts` (the core keeps tests in `test/`, not `__tests__`): a fake filesystem per OS: Homebrew `php` and the `php@8.3` keg, MacPorts `php82`/`php83`, Herd on macOS and Windows, distro names `/usr/bin/php8.3`, Scoop, Laragon, XAMPP; each once, in order, with its source.
- [ ] `wrappers.test.ts`: Lerd's `php` script is `lerd`; a `sail` script is `sail`; a `docker run … php` script is `container`; Herd's `php.bat` resolves to `php8x\php.exe`; a binary (not a script) is no wrapper; only the first 4 KB is read.
- [ ] `constraints.test.ts`: each constraint form; the highest usable match wins; a wrapper never wins; none → `phpMismatch` with the closest; no runtime → `phpNotFound`; Node ranges and `.nvmrc` forms (`20`, `v20.11.0`, `lts/*` → no constraint).
- [ ] `node.test.ts`: discovery with a fake filesystem; `packageManagerOf` for each lockfile and for none.
- [ ] `env.test.ts`: `childEnv` drops `ELECTRON_*` and `SUITE_*`; `withRuntimePath` puts the folders first, once, with the OS's separator and `Path` on Windows.
- [ ] `site-targets.test.ts`: null without a resolver; the registered resolver answers; unregister restores null.
- [ ] `code`'s existing tests (`applets/code/__tests__/php.test.ts`, `detect`, `runners/local`) pass unchanged except their import paths.

### 4.4 Done

- [ ] `pnpm test:unit packages/core/test/runtimes packages/core/test/code`; `rg "applets/code/php" packages/core` finds nothing outside `code`'s own re-export.
- [ ] PR against dev: `feat(core): shared PHP and Node runtimes (SITES-2)`.

## 5. WP 13.3 — core (`packages/core/src/applets/sites/**`)

**Owns:** `packages/core/src/applets/sites/**`, `packages/core/test/sites/**`, migration `010-sites.sql` (or the next free number), `packages/core/src/store/sqlite/sites.ts`. **May touch:** `store/{types,memory}.ts`, `store/sqlite/index.ts`, saved-path grants (a `sites` holder).

### 5.1 Files and interfaces

| File | What it holds |
|---|---|
| `detect.ts` | `detectSite(rootPath, fs)` → `SiteDetection` (files only; `.env` read in the core, no username or password returned) and the default process list of §3.1 per kind, package manager and OS |
| `argv.ts` | Placeholder filling (`{php}`, `{pm}`, `{port}`), port flags only where known, `PHP_CLI_SERVER_WORKERS` off Windows, the `cmd.exe /d /s /c` quoting for `.cmd`/`.bat` shims (§5.6) |
| `ports.ts` | Preferred ports from `sites.basePort`, unique across sites; probe = connect through the gate, then `listenLoopback(port)`; move up to `basePort + 799` |
| `supervisor.ts` | One per core: a pure transition function (§5.4) plus effects; spawn (`spawnInGroup`, log fd in append mode), readiness polling, backoff 1, 2, 4 … 30 s, five exits in 2 min → `crashLoop`, stop (SIGTERM, SIGKILL after 3 s; `taskkill /T /F`), the `public/hot` rule, `closeHooks` with `sites.stopOnQuit`, re-adoption by identity, `sites.state` at most 4 per second |
| `identity.ts` | `ps -o lstart=,comm= -p <pid>`; Windows `tasklist` + PowerShell `StartTime`; match within 2 s |
| `logs.ts` | Files under `<dataDir>/sites/<siteId>/logs/` (`0700`/`0600`), the start marker line, rotation at 5 MB, backwards paging, follow (`fs.watch` + 500 ms poll), ANSI stripped, `releaseOriginHooks` |
| `store.ts` + `store/sqlite/sites.ts` | `sites` and `site_processes` tables (§4.4) |
| `checks.ts` | `sites.checks`: folder, PHP, Node, `vendor/`, `node_modules/`, `.env`, `APP_URL`, the database's loopback port, each port |
| `targets.ts` | Registers the 13.2 site-target resolver at start-up |
| `handlers/*.ts` | Replace the stubs; `requireApproval({ applet: 'sites', riskClass: 'execute' })`; path grants (`notChosen`); `notLocalEnvironment` |

Note: `packages/core/test/projects/service.test.ts` links `sites/site` as "a kind the core doesn't know yet". Once 13.3 registers how a `sites/site` link resolves, switch those cases to another unknown kind (the mock's `projects.test.ts` now uses `later/thing`).

### 5.2 Tests (write first)

- [ ] Unit (no PHP needed): port allocator (busy, wrap, range end); argv per kind, package manager and OS, `cmd.exe` quoting; detection on fixture folders (`laravel`, `plain`, `node`, `vite`, `unknown`, missing `vendor`, `.env.example` only); the supervisor with a fake spawner and clock (ready, crash, backoff, crash loop, stop grace, quit); identity checks; log rotation and paging; follow released on window close; the `public/hot` rule.
- [ ] Contract: remove `mockOnly: '13.3'` from each case it passes (cases that start PHP are `coreNeeds: 'php'`).
- [ ] Core integration (`packages/core/test/sites/`, `plain` and `node` fixtures): a site answers HTTP; `kill -9` restarts it; five crashes give `crashLoop`; core close leaves no process group; a new supervisor re-adopts and refuses a pid with another identity.

## 6. WP 13.5 — applet UI (`packages/app/src/applets/sites/**`)

**Owns:** `packages/app/src/applets/sites/**`, `packages/app/test/browser/sites.spec.ts`, `e2e/specs/sites.spec.ts`, `e2e/pages/sites.ts`. **May touch:** `e2e/requires.ts` (`php-local`), `e2e/pages/index.ts`, `apps/desktop/src/main/dialog-options.ts`.

### 6.1 Files

- `applets/sites/index.ts` (applet definition: rail order 3, Lucide `Globe`), `applets/sites/locales/en.json`, one feature `features/manager/` (sidebar, header, Overview, Logs, Settings tabs, Add site dialog, empty states, commands of §11.3 with applet-scoped keys, hand-offs `sites.openSite` and `sites.openProject` with `handoff.describe` for the linkable one), `features/manager/locales/en.json`.
- Settings → {applet.sites}: `sites.basePort`, `sites.stopOnQuit`, `sites.autoRestart`; remove the three `ALLOWED_GAPS` entries.
- `isAllowedExternalUrl`: `http:` only for `127.0.0.1`, `[::1]`, `localhost` and `*.localhost`, each with an explicit port, no credentials; `https:` and `mailto:` unchanged. Tests refuse `http://example.com`, `http://127.0.0.1.evil.com`, `http://localhost@evil.com` and a non-loopback IP. Coordinator security review before merge.

### 6.2 Tests (write first)

- [ ] Unit: the view models (state pill per state, the primary action, the sidebar order "This project" first), the log view's follow/pause, the dialog's validation.
- [ ] Browser (`?scenario=sites`, one spec file through the check slot): empty states; Add site from the active Project; Start → running → URL; logs follow and pause on scroll; a crashing site shows its last lines and Restart; Settings' PHP picker with a disabled wrapper; keyboard-only walk; light and dark screenshots.
- [ ] e2e (written, not run: the daily dev run runs it): `e2e/specs/sites.spec.ts` as spec §12, needing `php-local`.

## 7. Requirement coverage

| Req | Contract (13.1) | Core | UI (13.5) |
|---|---|---|---|
| SITES-1 | `sites.detect`, `sites.create`, `SiteDetection` | 13.3 `detect.ts` | Add site dialog |
| SITES-2 | `sites.runtimes`, `PhpRuntime`, `NodeRuntime` | 13.2 | Settings' PHP picker |
| SITES-3 | `sites.start/stop/restart`, `Site.url` | 13.3 supervisor, ports | header, Overview |
| SITES-4 | `sites.logs.*`, `sites.log` | 13.3 `logs.ts` | Logs tab |
| SITES-5 | `SiteRuntime`, `sites.state`, settings | 13.3 supervisor, identity | crashed process view |
| SITES-6 | `sites.checks` | 13.3 `checks.ts` | Overview checks |
| SITES-7 | `sites/site` link, `sites.openSite`, `sites.openProject` | 13.3 handlers | sidebar, hand-offs |
| seam | `sites.branches.*`, `sites.runBranch` + `pullRequest`, `sites.resetBranchDatabase` | 13.7 (Phase 2) | 13.12 (Phase 2) |

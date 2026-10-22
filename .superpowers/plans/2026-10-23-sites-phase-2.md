# Local sites (`sites`): the rest of Phase 2 — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Write each task's tests first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Superset task ROB-180, plan only. No code until the coordinator approves it.

**Goal:** finish SITES-10 to SITES-14, so `sites` becomes a daily local dev loop:
- a committed recipe that runs only after approval, and imports from the tools a project already uses;
- `http://<slug>.localhost:8180` names through a loopback router;
- the project's own Compose or Sail services, or generated ones;
- a health ladder with one fix per rung, and the Laravel log;
- a Home section, palette verbs, and hand-offs to `database` and `code`.

**Architecture:**
- **Contract:** one additive PR first, 2.28.0. It also carries the mock and the contract cases, as 13.1 carried 13.4.
- **Core:** parallel PRs in `packages/core/src/applets/sites/**`, plus the router in `packages/egress`, which runs on a worker thread of the core.
- **UI:** parallel PRs in `packages/app/src/applets/sites/**` that build against the mock.
- **Other lanes:** two small amendments, in `code`'s lane (13.13) and `database`'s lane (13.14).

**Tech stack:**
- TypeScript, zod 4, Vue 3 with the `Common*` wrappers, and Vitest.
- `node:http`, `node:net` and `node:dns`, inside `packages/egress` only.
- `worker_threads` in the core.
- The user's own `docker compose` or `podman compose`, as argv.
- New dependency: `yaml` ^2.9.1 (ISC). It was published 2026-09-11 and is already in the lockfile as vite's peer.

**Spec:** `docs/superpowers/specs/2026-10-20-sites-applet-design.md`, especially:
- §2, §4.2, §4.3, §4.6–§4.9, §6.3, §7.2, §8, §10, §11, §12, §13 and §14, with the coordinator approval;
- `briefs/sites-phase2-plan.md`, `briefs/sites-run-branch.md`, `briefs/sites-branch-ui.md`, `briefs/sites-fork-hardening.md` and `briefs/sites-fork-runs.md`;
- `.superpowers/plans/2026-10-21-sites-run-branch.md` (13.7's builder's choices, which still hold).

## Global constraints

- **Writing names:**
  - Never write the product name or an applet's display name. Code uses `@suite/brand`; text writes `{brand}` and `{applet.sites}`.
  - Every user-facing string goes in `features/manager/locales/en.json`, or the owning feature's locale file.
- **UI:**
  - `Common*` wrappers only.
  - A `data-testid` on every interactive element.
  - 13.12a's ids stay as they are.
- **Contracts are frozen** in feature branches. Everything in §4 lands in the contract PR first.
- **Commands are argv arrays,** never shell strings.
  - A recipe token never starts with `-` in program position, and holds no NUL.
  - At most 64 tokens of at most 4,096 characters each (`SiteArgvSchema`).
  - A `.cmd`/`.bat` program refuses any argument with a `cmd.exe` metacharacter (`^ & | < > % ! "` or a newline): `unsafeArgument` (§5.6).
- **What {brand} never touches:**
  - It never writes the user's own `.env`. The one exception is creating a missing `.env` from `.env.example` (O_EXCL), and only when the user presses that action.
  - It never takes ports 80 or 443 by default.
  - It never changes DNS, the hosts file, certificates, PATH or the firewall.
  - It never installs a container runtime.
- **Network:**
  - Listeners bind loopback only.
  - Every outbound host is in the egress ledger. In Phase 2, the core's own sockets reach loopback only.
- **Logs and container output** stay in the site view. They never enter `app.diagnostics`, the timeline, notifications or the core's log. They render as text, never HTML.
- **New dependencies are at least 48 h old.**
- **Checks and e2e:**
  - Workers run only the test files they write or change, and lint only their changed files.
  - e2e specs are written, never run, in a feature branch.
- **Each PR before it opens:**
  - the `designing-solid-dry` and `reviewing-for-security` skills on the diff;
  - the checklist rows answered with file:line;
  - a Conventional Commits title that lists the requirement ids.

## Review focus

The five inputs most likely to bite a user that no single task's happy path exercises. Each has a test in the task that owns it.

1. **A Sail project whose compose file publishes `${FORWARD_DB_PORT:-3306}:3306`** (every interface). Starting its services must not expose MySQL on the LAN. Owner: PR 7, `services-override.test.ts`.
2. **A browser page that sends the router a request it shouldn't proxy:**
   - a request with `Host: evil.example` (DNS rebinding);
   - an absolute-form target (`GET http://example.com/`);
   - `CONNECT`;
   - a `Host` for a stopped site.

   It gets a refusal or a page, and no byte reaches anything but a running site's loopback port. Owner: PR 4, `router.test.ts`.
3. **A `git pull` that changes `sites.processes` in the project file.** The next Start asks again before running anything. Owner: PR 2, `recipe-approval.test.ts`.
4. **A `storage/logs/laravel.log` that is a link to `~/.ssh/id_ed25519`, a FIFO or a 3 GB file.** Following it reads nothing outside `storage/logs`, never hangs, and reads at most one page. Owner: PR 6, `app-log.test.ts`.
5. **Docker installed with its daemon stopped, or only Podman, or a Compose older than 2.24.4.** Each is a named state with a clear message, never an error toast. Owner: PR 7, `services-runtime.test.ts`.

---

## 1. C4 re-check of the design against `dev` (a73d61b3, 2.27.0)

### 1.1 What is already on `dev`

| Design item | On `dev` | Where |
|---|---|---|
| `main.confirmProgram` `use: 'siteCommand'` | yes (2.18.0) | `contracts/src/main.ts:63`; core `branches/service.ts:248-260` |
| `EgressSource { kind: 'site', id }` | yes (2.18.0) | `contracts/src/egress.ts:20,67`; `noteUse` in `branches/steps.ts:161-167` |
| `runtimes/site-targets.ts` registry and the `sites` resolver | yes (13.2, 13.3) | `core/src/runtimes/site-targets.ts`; `applets/sites/targets.ts`, registered at `service.ts:231` |
| `code` asks the registry | **no** | `code/targets.ts:104-105` still answers `unsupportedTarget` |
| `SafetyOrigin 'sites'` | **no, and not needed** | branch databases go through the structure service with origin `structure` (13.7 plan, builder's choice 2; `branches/database.ts:8-9`) |
| `sites.routerPort`, `worktreesFolder`, `containerRuntime` | **no** | `contracts/src/settings.ts:100-104` has the three Phase 1 keys only; `ROUTER_PORT = 8180` is a constant (`branches/plan-common.ts:23`) |
| The `sites.branch` recipe | yes, core-only schema | `branches/recipe.ts` (`BranchSchema`, `RUN_KEYS`, `isProgram`) |
| `sites.processes`, `php`, `docroot`, `services` | **no** | the comment at `recipe.ts:15-16`; `origin` is always `'detected'` (`view.ts:107`) |
| `SiteDetection.managers` | shaped, never filled | `contracts/src/applets/sites/sites.ts:187, 390` |
| `SITE_CHECK_IDS` | Phase 1 ids | `sites.ts:192-202`. The comment says Phase 2 adds ids and an action |
| The `database.openConnection` hand-off | **catalogue only** | `handoffs.ts:215-220`; the app registers `database.openEnvironmentConnection` (`connections/feature.ts:158-169`) and nothing as `database.openConnection` |
| `database.createConnectionFromEnv` | provisional, unregistered | `handoffs.ts:134-140` |
| `connections.quickConnect` | an app command, not a hand-off | `connections/feature.ts:193-199` |
| A "run branch <name>" palette verb on `sites.runBranch` | **can't work** | the catalogue envelope is a `z.strictObject` (`handoffs.ts:37-43`) and `payload.branch` is required, while the palette sends `{ …, payload: {}, query }` |
| `docker compose` helpers | in `code` | `code/docker.ts` (`dockerBinary`, `runCommand`, `hasComposeFile`, `composeArgs`, `dockerServices`). Applets can't import each other |
| Worker threads in the core | a precedent | `driver-sqlite/src/worker/client.ts` `workerFile()` plus the `'sqlite-worker'` rollup input (`apps/desktop/electron.vite.config.ts:79-85`) |
| The `suite/no-raw-network` lint | bans `net`, `tls`, `http(s)`, `http2`, `dgram` and `undici` outside `packages/egress/src/` | `tools/eslint-plugin/src/rules/no-raw-network.js:10`. It does not ban `dns` or `worker_threads`, so the router and the `*.localhost` probe live in `packages/egress` by choice (§7.2) |
| `isAllowedExternalUrl` | `https:`, `mailto:`, and loopback `http:` with a port | `http://shop.test` (Valet) can't open: Copy only until Phase 3 |
| `ResolvedTarget.local` for `code` | `{ kind, binary, cwd }`, no `env` | `code/runners/types.ts:8-11`; `runners/local.ts` uses `childEnv()` |
| Mock must implement every method | enforced | `mock-core/test/catalog.test.ts:56-57`, `every-method.test.ts` |

### 1.2 Edits the coordinator applies to the spec files

Section numbers are the sites design's unless named otherwise.

1. **§4.2 "Other contract changes"**
   - Replace the 13.6 sentence with: "13.6 (in two PRs): 2.18.0 added `main.confirmProgram`'s `'siteCommand'` and `EgressSource` `{ kind: 'site'; id }`. 2.28.0 adds the rest: the project-file section schema, the recipe, services and check-fix methods, the router, worktree and container settings, `code`'s `CodeRunTarget` `{ kind: 'site'; siteId }` and `code.newScratchpad`'s `siteId?`, and `database.openConnection`'s `database?`. `SafetyOrigin` gains nothing: branch databases are created and dropped through the structure service, origin `structure`."
   - Strike "`SafetyOrigin` gains `'sites'` (decided as `structure`)".
2. **§4.2 methods table**
   - Add the rows `sites.checks` (13.3) and `sites.branches.refs` (13.12a).
   - Add this plan's §4.3 methods with their WPs: `sites.recipe.get`, `.suggest`, `.save` (13.8); `sites.services.list`, `.start`, `.stop`, `.add`, `.logs` (13.10); `sites.checks.fix` (13.9).
3. **§4.2 Settings:** `sites.routerPort` (8180, 80–65,535); `sites.worktreesFolder` (`''`, not portable); `sites.containerRuntime` (`'auto' | 'docker' | 'podman'`).
4. **§4.3 Section shape**
   - Add `"node": "^22"` (a Node constraint; recipe import fills it from `mise.toml` and `.tool-versions`).
   - A process entry is `{ run, port?, start? }`, with `start: 'auto' | 'manual'` (default `auto`).
   - At most 16 process keys. Service names match `^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$`, with at most 32 in `start`.
   - The file's forbidden keys (`password`, `secret`, `token`, `user`, `username`, …) apply at any depth.
   - The schema lives in `@suite/contracts` (`SitesProjectSectionSchema`), so the core and the recipe editor validate the same way.
5. **§4.3 Save to repository:** replace the last bullet with "**Save to repository** writes the Recipe tab's form, which starts from the file, or from `sites.recipe.suggest` when there is none. The suggestion includes the site's personal processes. The core keeps keys this version doesn't know, and drops each personal override the file now holds. {brand} never stages or commits."
6. **§4.6 "Called by `sites`"**
   - `database.openConnection` is registered by 13.14; until then it is hidden.
   - A main site's Open database uses `database.openEnvironmentConnection`.
   - `database.createConnectionFromEnv` stays provisional and hidden.
   - `connections.quickConnect` is an app command. The core grants a branch's SQLite file, which it created, the `database` path grant, so opening it needs no re-pick.
7. **§4.8 router row:** "Listens on `127.0.0.1` and `[::1]` (when the system has IPv6 loopback) on a worker thread. It forwards only to a running site's own port on `127.0.0.1`. The health ladder's `*.localhost` check is one `dns.lookup` of a fixed name, through `packages/egress`."
8. **§6.3:** "The registry and the `sites` resolver exist (13.2, 13.3). 13.13 is `code`'s side: `targets.ts` asks `resolveSiteTarget`, and `ResolvedTarget.local` gains `env`."
9. **§7.2:** replace the router bullet with a pointer to this plan's §3.2, and the Safari bullet with this plan's §3.2's resolution table.
10. **§8 Phase 2:** add these decisions:
    - published ports are moved to loopback through a {brand}-written override file (Q1);
    - generated services hold no credentials (Q3);
    - service logs are one-shot reads, never files;
    - quitting stops only the services {brand} started;
    - "Run with Sail" (the app in its container) moves to Phase 3 (Q2).
11. **§10.1:** add "The approval key is `{ use: 'siteCommand', name: <main site name>, program: <main site root>, args: <the process command lines> }`. A branch site uses its main site's recipe and key: the recipe always comes from the main checkout's file, never from a branch's."
12. **§10.2:** replace the mapping sentence with this plan's §3.1.3.
13. **§10.4:** replace the paragraph with this plan's §3.3 rung table.
14. **§10.5:** "'run branch <name>' is its own command, `sites.runBranchNamed` (not a catalogue hand-off), which opens the Run branch dialog pre-filled."
15. **§11.1, §11.3, §11.4:**
    - two new tabs, Recipe and Services;
    - the commands `sites.startSite`, `sites.openSiteUrl` and `sites.runBranchNamed`;
    - the test ids in this plan's §5 PR 9–11 tasks.
16. **§13 Phase 2 table:**
    - 13.11 is folded into 13.6, as 13.4 was into 13.1;
    - 13.8 to 13.12 are split into the PRs of this plan's §5, with their lanes;
    - 13.13 and 13.14 keep the coordinator's approved lane amendments.
17. **02-contracts §5:** a §5.ae note for 2.28.0 (the coordinator writes it once the contract PR is open).

## 2. Builder's choices (where the design left a choice, or the code already answers)

1. **The contract PR carries the mock and the contract cases** (13.11 folded in). Each case for a core that isn't built yet is `mockOnly: '<WP>'`, and the core PR that builds it drops the tag.
2. **The recipe has three layers,** key by key: detected, then the project file, then personal.
   - Personal is `sites.update`'s `processes[key].run` and `port`, saved in the site record's `processes` JSON.
   - `null` in the file removes a detected process. `run: null` in a personal patch drops that personal override.
   - `SiteProcess.origin` names the top layer.
   - A site without a Project has detected and personal layers only.
3. **One approval covers a site's whole non-detected command list** (its `project` and `personal` processes, sorted by key, each line `<key>: <commandLine(argv)>` as `branches/recipe.ts` writes it). It goes through `ensureProgramApproved` (`programs/approve.ts:87`), so it is stored as a hash and remembered across restarts.
   - Starting one process asks for the whole list once, and nothing again until a command changes.
   - Detected commands never ask.
4. **A branch run's box (13.7) gains the process lines** after its setup and build lines. When it is approved, the core also records the main site's process key (`store.programApprovals.add`), because the user saw those exact lines. Starting the branch site then never asks a second time.
5. **The router is in `packages/egress`, on a worker thread.** The worker gets a route table (`host → port`) over `postMessage`, and never imports `@suite/*`.
   - The core builds the table from running sites and sends it whenever a site's state or URL changes.
   - It starts with the first site start, restarts when `sites.routerPort` changes, and stops at core close.
6. **`Site.url` becomes the router URL** while the router listens and the site's `web` (or `dev`) process runs. The new `Site.directUrl` is always the loopback URL.
   - Open in browser uses the router URL, unless the health ladder found that this system doesn't resolve `*.localhost`. Then it uses `directUrl`.
   - `noRouter` appears in a branch plan only when the router isn't listening.
7. **Services belong to a main site.** A branch site uses its main site's services (the same database server, its own database).
8. **Service logs are one-shot `docker compose logs --tail` reads,** returned to the window that asked and never written to disk. Container output can carry secrets, so {brand} keeps no copy of it.
9. **The shared Compose helpers move** from `code/docker.ts` to `packages/core/src/containers/`, and `code` imports them from there, with no behaviour change (Q5, as 13.2 did for runtimes).
10. **One-off fix tasks** (`composer install`, the package manager's frozen install) run as supervisor slots with no restart, keys `task-vendor` and `task-packages`. Their logs show in the Logs tab like any process.
11. **The Laravel log is the reserved log key `app`:** read and follow only, on Laravel sites. `clear` refuses it with `readOnlyLog`. `logs.ts` gains read-only external sources, so paging and following are reused.
12. **The `*.localhost` check looks up one fixed name, `resolver-check.localhost`, once per core lifetime.** `sites.checks({ migrations: true })` and the ladder's refresh renew it. A fixed name puts no site name into a DNS query that a non-conforming resolver might forward (Q7).
13. **`sites.worktreesFolder`:** when it is set, a branch worktree goes to `<folder>/<project folder>.worktrees/<branch slug>`. It must be an absolute existing folder, outside the Project folder, checked at plan time.
14. **"Run with Sail" (the app in its container) is deferred to Phase 3** (Q2). Sail projects get their services from Sail's compose file, and the app runs natively.

## 3. Design

### 3.1 The project-file recipe (13.8, SITES-11)

#### 3.1.1 Schema

`SitesProjectSectionSchema` is a `z.looseObject` in `packages/contracts/src/applets/sites/recipe.ts`.

| Key | Type and rule |
|---|---|
| `php` | a Composer constraint, ≤ 64 characters, `^[0-9^~<>=*.| ,-]+$` |
| `node` | a Node constraint, same rule |
| `docroot` | a relative path, ≤ 255 characters, no `..` segment, not absolute |
| `processes` | `Record<ProcessKey, { run: SiteArgv; port?: boolean; start?: 'auto' \| 'manual' } \| null>`, ≤ 16 keys, key `^[a-z][a-z0-9-]{0,31}$` |
| `services` | `{ compose?: string (a relative path, as docroot); start?: string[] (≤ 32 service names) }` |
| `branch` | lifted unchanged from `branches/recipe.ts`: `database`, `setup`, `build` (≤ 20 commands each), `env` (≤ 64 keys, not `isSecretKeyName`, not the run's own keys, one-line values) |

- **The program rule** (`argv[0]`) is the same everywhere: `{php}`, `{pm}`, a bare name on the site's `PATH`, or a relative path inside the site folder. `{port}` may appear inside any later token (`--port={port}`).
- **A process that takes a port** (`port: true`) has readiness `port`. Any other process has readiness `spawned`.

#### 3.1.2 What needs approval, and how it is keyed

- Every command the core would run that came from the file or from personal settings needs approval.
- **The key** is `programHash('siteCommand', <main site name>, <main site root>, <the command lines>)`.
  - Any change re-asks: a token, a key, a new or removed process, or a port flag that changes the argv.
  - Placeholders stay unfilled in the lines, so a PHP upgrade doesn't re-ask.
- **When it is asked:**
  - by `sites.start` and `sites.restart`, before any spawn, when the list isn't approved;
  - by `sites.branches.apply`, as part of its existing box (choice 4).
- **A decline** answers `PROMPT_CANCELLED` and starts nothing. `askOnce` remembers the decline for the core's session.
- **`Site.recipe.approval`** (`notNeeded` | `needed` | `approved`) lets the UI say so before Start.
- **The recipe never runs from the file without the box.** An invalid section shows its problem, and the core falls back to the detected and personal layers. A broken file never stops the site.

#### 3.1.3 Import (`sites.recipe.suggest`)

- **What it reads, and how:**
  - It reads files only: never executed, through the no-follow reader, each ≤ 1 MB.
  - YAML is parsed with `yaml`'s `parse(text, { maxAliasCount: 100, uniqueKeys: true })`.
  - It returns `{ section, sources }`. `sources[]` is `{ kind, file, used: string[], skipped: string[] }`: dotted keys, and for `skipped` a short reason code.
- **It writes nothing.** The Recipe tab shows the suggestion, and only Save to repository writes.

| Source | Maps to |
|---|---|
| detection | the detected processes, as `processes` entries |
| personal settings | personal processes, as `processes` entries |
| `composer.json` `scripts.dev` | Laravel's `npx concurrently … --names=…` line split into processes. `php artisan serve` becomes `web` (the detected argv, `port: true`); `php artisan queue:listen …` becomes `queue`; `npm run dev` (or pnpm, yarn, bun) becomes `vite` with the detected port flags; `php` becomes `{php}`; a package manager becomes `{pm}`. A command needing a shell (`&&`, `\|`, `;`, `>`, `<`, `$(`, a backquote) or run through `npx` or `bunx` is skipped (`needsShell`, `downloads`). `php artisan pail` is skipped (`appLog`: the Laravel log is shown already) |
| `composer.json` `scripts.setup` | its argv-clean steps become `branch.setup`. The run's own steps are skipped: `composer install`, the package manager's install, `artisan migrate*`, `artisan key:generate` and `php -r …`. `{pm} run build` becomes `branch.build`. `@php` becomes `{php}`; `@composer …`, `@putenv` and PHP callbacks are skipped |
| `herd.yml` | `php: "8.3"` becomes `php: "8.3.*"`. `services` names are mapped into `services.start` only when the site's compose file has services by those names; otherwise they are skipped (`herdService`) |
| `.lerd.yaml` | the PHP version becomes `php`; workers become processes (`queue` → `{php} artisan queue:work`, `schedule` → `{php} artisan schedule:work` with `start: 'manual'`, `horizon` → `{php} artisan horizon`, `reverb` → `{php} artisan reverb:start`). The builder writes the fixture from Lerd's own documentation, and unknown worker names and keys are skipped |
| Sail's compose file | `services.compose` = the file; `services.start` = every service except the app's (`laravel.test`, or the service built from `vendor/laravel/sail/runtimes/*`); `php` from the runtime folder's version (`8.4` → `8.4.*`) |
| `.ddev/config.yaml` | `php_version` becomes `php`; `database` is skipped (`ddevDatabase`: DDEV runs its own) |
| `mise.toml` `[tools] node`, `.tool-versions` `nodejs` | `node` (`.nvmrc` and `.node-version` are already detected) |

#### 3.1.4 Save to repository (`sites.recipe.save { siteId, section }`)

- **Refusals:**
  - a site without a Project: `INVALID_INPUT` `noProject`;
  - no project file: `INVALID_INPUT` `noProjectFile` (the UI offers to create it with `projects.writeFile`, as `deploy`'s recipe tab does);
  - a broken file: `PROJECT_FILE_INVALID`;
  - an invalid section: `INVALID_INPUT` naming the path.
- **On success** it writes with `writeProjectFileSection(root, 'sites', section)` (`projects/file.ts:137`), then drops each personal override that the saved section now holds, and returns the `Site`. It never stages or commits.

#### 3.1.5 Other tools on the machine (`SiteDetection.managers`, §10.3)

- **What it reads:** read-only, no-follow, ≤ 1 MB per file.
- **Lerd:** `~/.local/share/lerd/sites.yaml` (`path`, `domains`, `secured`).
- **Valet:** `~/.config/valet/config.json` (`paths`, `tld`) and the links in `~/.config/valet/Sites/`.
- **Herd:** `~/Library/Application Support/Herd/config/valet/` on macOS and `%USERPROFILE%\.config\herd\config\valet\` on Windows, in the same format.
- **DDEV:** `.ddev/config.yaml` `name` gives `https://<name>.ddev.site`.
- **Sail:** gives `http://localhost:<APP_PORT or 80>`.
- **Matching and URLs:** a match is a path equal to the site's root (realpath, case-folded where the OS folds). A URL is kept only when it parses as `http:` or `https:` with a DNS-label host. The site view shows it with Open when `isAllowedExternalUrl` accepts it (https, or loopback http), and Copy otherwise.

### 3.2 The `*.localhost` router (13.9, SITES-10)

**API**, in `packages/egress/src/router/` and exported from `@suite/egress`:

```ts
export interface RouterRoute { host: string; port: number | null; link: string | null } // host: lowercased `<slug>.localhost` or `<branch>.<slug>.localhost`; port null: the site is stopped
export interface RouterPages { unknown: PageText; stopped: PageText; unreachable: PageText } // PageText: { title: string; body: string; linkText?: string }, already localised by the core
export interface LoopbackRouter { readonly port: number; setRoutes(routes: readonly RouterRoute[]): void; onExit(listener: (error: Error | null) => void): void; close(): Promise<void> }
export function startLoopbackRouter(options: { port: number; pages: RouterPages; workerFile?: string }): Promise<LoopbackRouter>; // the worker
export function listenLoopbackHttp(port: number, route: (host: string) => RouterRoute | undefined, pages: RouterPages): Promise<LoopbackListener>; // in-thread; what the worker runs
export function resolvesToLoopback(name: string): Promise<boolean>; // `*.localhost` names only, else throws
```

**Rules:**

| Concern | Decision |
|---|---|
| Bind | `127.0.0.1:<sites.routerPort>`, and `[::1]` on the same port when the system has IPv6 loopback (`EADDRNOTAVAIL` there is ignored; Chrome tries `::1` first for `*.localhost`). Never `0.0.0.0`. `EADDRINUSE` or `EACCES` on 127.0.0.1 rejects `startLoopbackRouter` with `IO_ERROR` `routerPortInUse` |
| Port | 8180 by default (D3). 80 works where the OS lets a user bind it (macOS, Windows); on Linux it fails with `EACCES`, and the ladder says so |
| Host routing | `Host` is required (a missing one gets 400). It is lowercased, its trailing dot removed, and its port must equal the router's (or be absent when the router is on 80). It must end in `.localhost` and match a route exactly. Anything else gets the `unknown` page (404). A rebinding attacker's `Host` is their own domain, so DNS rebinding reaches only that page |
| Targets | origin-form only (`req.url` starts with `/`). Absolute-form and asterisk-form get 400; `CONNECT` gets 405, and the socket is closed. The upstream is always `{ host: '127.0.0.1', port: route.port }`, with the path passed through unchanged: the router can't become an open proxy |
| Headers | `Host` is kept (Laravel builds URLs from it, matching a branch's `APP_URL`). Hop-by-hop headers are dropped (`Connection` and the headers it names, `Keep-Alive`, `Proxy-*`, `TE`, `Trailer`, `Transfer-Encoding`, and `Upgrade` outside an upgrade). Added: `X-Forwarded-For: 127.0.0.1`, `X-Forwarded-Proto: http`, `X-Forwarded-Host`, `X-Forwarded-Port` |
| Limits | header block ≤ 16 KiB (`maxHeaderSize`, 431 above it); URL ≤ 8 KiB (414); `headersTimeout` 30 s; `keepAliveTimeout` 5 s; an idle HTTP socket closes after 120 s; `requestTimeout` off, so long polling and slow uploads work; `maxConnections` 512; upstream connect 5 s, then a 504 `unreachable` page. Bodies stream both ways with backpressure and are never buffered, so they have no size cap (PHP's `post_max_size` applies) |
| Upstream down | `ECONNREFUSED` gives a 502 `unreachable` page ("starting or crashed", with the link) |
| WebSocket | `upgrade` events with `Upgrade: websocket` are routed the same way: a `net.connect` to `127.0.0.1:<port>` (5 s), the request line and headers written as received, then sockets piped both ways with no idle timeout. Other upgrades (`h2c`) get 400. Vite's HMR usually connects straight to Vite's own port (Vite ≥ 6.0.9's default CORS allows `*.localhost` origins); the router's upgrade path serves apps whose HMR or WebSocket shares the web port |
| Pages | static HTML from `RouterPages`, with `Content-Type: text/html; charset=utf-8`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`. The `Host` is never echoed, and the page never lists other sites. A stopped site's page links `sites.openSite` through `formatDeepLink` (scheme `brand.executableName`), built by the core |
| Worker | `startLoopbackRouter` runs `new Worker(workerFile)`. `workerFile` is found like `driver-sqlite`'s `workerFile()`: `router-worker.js` next to the bundle, else `worker.ts` from source (tests), which imports only built-ins and local `.ts` files. Messages: core → worker `{ type: 'routes', routes }` and `{ type: 'close' }`; worker → core `{ type: 'listening', port }` and `{ type: 'error', code }`. RPC never waits on proxied traffic |
| Crash | the core restarts the worker after 1 s, 2 s, 4 s … up to 30 s. Five exits in 2 minutes stop the restarts: state `failed`, shown by the ladder's `router` rung |
| Egress | loopback only: exempt and never listed. `resolvesToLoopback` refuses any name not ending in `.localhost`, calls `dns.lookup(name, { all: true })` with a 2 s deadline, and is true only when every address is loopback. The `./testing` recorder treats lookups of `*.localhost` names as loopback queries, not ledger hosts |
| Admin and system files | none |

**`*.localhost` resolution per OS.** The builder re-tests the "system resolver" column on each OS, by hand, and records the result in `e2e/manual-checks.yaml`. Expected:

| Client | macOS | Windows | Linux |
|---|---|---|---|
| Chrome, Edge, Firefox ≥ 84 | resolve `*.localhost` to loopback themselves | same | same |
| curl ≥ 7.78 | resolves it itself | same | same |
| Safari | depends on the system resolver | — | — |
| The system resolver (`getaddrinfo`; PHP's own HTTP calls; other CLI tools) | to be tested | usually not (only `localhost` itself) | yes with systemd-resolved or nss-myhostname; otherwise not |

**The fallback:**
- The direct `http://127.0.0.1:<port>` URL is always one click away (`Site.directUrl`, the header's second link).
- When the check fails, Open in browser uses it, and the rung says which tools are affected.
- PHP's own calls to the site's router URL are named as the known caveat.
- Nothing is installed, and no system file is written.

### 3.3 The health ladder and the Laravel log (13.9, SITES-13)

The rows come back in this order. The UI shows each row and marks the first one that isn't `ok` or `skipped`, with its single action.

| Rung | Checked by | Timeout | Shows / problem | Action |
|---|---|---|---|---|
| `folder` | `stat` of the root | — | `folderMissing` | — |
| `windowsPath` | Windows: the root under `\\wsl$\` or `\\wsl.localhost\`; Linux under WSL (`/proc/version` names Microsoft): the root under `/mnt/<drive>/` | — | warning `wslPath`, suggesting a Defender exclusion (Windows) or the Linux file system (WSL). Never applied | — |
| `php`, `node` | as today, plus the recipe's `php` and `node` | detection's 5 s, cached | as today | — |
| `vendor` | `vendor/` present (Laravel: required) | — | `vendorMissing` | `composerInstall`: `composer install --no-interaction` as task `task-vendor` |
| `nodeModules` | `node_modules/` present when the site uses Node | — | `nodeModulesMissing` | `packagesInstall`: the lockfile's frozen install (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --immutable`, `bun install --frozen-lockfile`) as task `task-packages` |
| `env` | `.env` present | — | `envMissing` | `copyEnvExample`, shown only when `.env.example` exists: copies it to `.env` with O_EXCL, no-follow, `0600`. Never overwrites |
| `appKey` | Laravel: `.env` `APP_KEY` non-empty | — | `appKeyMissing`; the text names `php artisan key:generate` (with Copy). {brand} doesn't run it, because it would write the user's `.env` | — |
| `appUrl` | as today, against `Site.url` (the router URL once listening) | — | warning | — |
| `port` (per process) | as today | 1 s per probe | `portInUse` | — |
| `router` | the router's state | — | `routerPortInUse` / `failed`; skipped while no site runs | — |
| `localhostNames` | `resolvesToLoopback('resolver-check.localhost')`, cached per core lifetime | 2 s | warning `localhostNotResolved`, naming Safari and command-line tools; skipped while the router isn't listening | — |
| `database` | as today: a TCP connect to `.env`'s host and port, loopback only | 1 s | warning | — |
| `migrations` | Laravel, only when the caller passes `migrations: true` (the user pressed Check migrations): `{php} artisan migrate:status --no-ansi --no-interaction`, after `requireApproval` `execute` (allow on `local`) | 15 s, then the tree is killed | the count of `Pending` lines only (`migrationsPending`, `values.pending`). The output is never returned, stored or logged. A non-zero exit gives a warning with `values.exitCode` | — |
| `processes` | every enabled process `running` | — | warning `notRunning` with the keys | — |

**The fix actions.** `sites.checks.fix { siteId, action }` → `{ process: ProcessKey | null }`.
- It applies `requireApproval` `execute` to the tasks, which run {brand}-built argv and need no `siteCommand` box.
- The caller follows the returned task key in the Logs tab. The task's end arrives as `sites.state` (state `stopped` with `exitCode`).

**The Laravel log (`app`):**
- **Laravel sites only.** The file is the newest by modification time of `storage/logs/laravel.log` and `storage/logs/laravel-YYYY-MM-DD.log` (the `daily` channel). It is re-picked on every poll.
- **Opening it:**
  - read-only, `O_NOFOLLOW`, regular files only;
  - the folder's realpath must be `<root>/storage/logs`;
  - a FIFO, socket or device is refused, as is a file that resolves elsewhere.
- **Following it:**
  - It starts at the end.
  - Rotation is a new name, a new inode, or a size below the read offset. Any of them reopens the file at 0 and sends `reset`.
  - Pages are capped as `sites.logs.read` caps them (≤ 2,000 lines, ≤ 1 MB, lines over 8 KB cut).
- **Where it shows:** it is never copied into `<dataDir>`, and never shown outside the site view.

### 3.4 Services (13.10, SITES-12)

**The runtime:**
- `containerTool(setting)` in `packages/core/src/containers/runtime.ts`:
  - `auto` looks for `docker`, then `podman`;
  - the search covers `PATH`, plus `/usr/local/bin`, `/opt/homebrew/bin`, `~/.orbstack/bin` and `~/.rd/bin` on POSIX, and `%ProgramFiles%\Docker\Docker\resources\bin` on Windows.
- Then `<tool> compose version --short` (5 s; failure is `noCompose`) and `<tool> info --format {{.ServerVersion}}` (10 s; failure is `daemonDown`).
- The result is cached for 30 s. States: `ready` | `notInstalled` | `daemonDown` | `noCompose`. Each has a plain message, and "Docker absent" is a normal state: `sites.services.list` answers it with `services: []`.

**The compose file:**
- The recipe's `services.compose`: relative, resolving inside the site folder, a regular file, no-follow.
- Otherwise the first of `compose.yaml`, `compose.yml`, `docker-compose.yml`, `docker-compose.yaml` in the root.
- Otherwise the generated file, if one exists.
- **Sail** means `laravel/sail` in `composer.json`'s `require-dev` and a service built from `vendor/laravel/sail/runtimes/*`. Its app service is never started (the app runs natively).

**The commands,** argv only, `execFile` with `windowsHide`, `childEnv()`, and `maxBuffer` 1 MiB:
- **Base:** `[tool, 'compose', '--ansi', 'never', '--project-directory', root, '-f', file, ...(override ? ['-f', override] : [])]`.
- **list:** `config --format json` and `ps --all --format json`.
  - From `config` it reads names, images, ports and build contexts only, in memory. That output holds interpolated `.env` values, so it is never logged or returned.
  - `ps` gives state, health and publishers.
- **start:** `up -d <services>` (10 minutes, for pulls).
- **stop:** `stop <services>` (60 s).
- **logs:** `logs --no-color --no-log-prefix --timestamps --tail <n ≤ 2000> <service>` (15 s; lines over 8 KB cut).
- **Service names** are validated against the `config` list before any command (`INVALID_INPUT` `unknownService`).

**Loopback only:**
- **The override file.** Before `up`, every published port whose `host_ip` is missing or not loopback goes into `<dataDir>/sites/<siteId>/compose/loopback.override.yaml` (`0600`, folder `0700`):
  - the format is `services: { <name>: { ports: !override [ { target, published, protocol, host_ip: "127.0.0.1" } … ] } }`;
  - it is written as YAML flow style with JSON-quoted values, so the file needs no YAML library.
  - `!override` needs Compose ≥ 2.24.4, read from `compose version --short`. `services.loopbackOnly` is `enforced`, `notNeeded` or `unsupported`.
- **When it is unsupported,** `start` refuses with `INVALID_INPUT` `lanPorts` (listing the ports) unless the caller passes `allowLan: true`, which the UI sends only after showing which ports would be reachable from other computers (Q1).
- **A generated file** always binds `127.0.0.1`.

**Generated services (`sites.services.add { siteId, kinds }`):**
- `kinds` ⊆ `mysql`, `postgres`, `redis`, `mailpit`. The file is `<dataDir>/sites/<siteId>/compose/compose.yaml` (`0600`), with compose project `sites-<slug>-<first 6 hex of the site id>`.
- **Images:** `mysql:8.4` (with `MYSQL_ALLOW_EMPTY_PASSWORD: "yes"` and `MYSQL_DATABASE`), `postgres:18` (with `POSTGRES_HOST_AUTH_METHOD: trust`, `POSTGRES_DB`, and its volume at `/var/lib/postgresql`), `redis:8`, and `axllent/mailpit` at the current `v1` tag.
  - The builder pins the exact tags from Docker Hub when building and lists them in the PR.
  - Each kind gets a named volume. The database name is `.env`'s `DB_DATABASE` when it is a plain identifier, else the slug with `_`.
- **Ports:** `127.0.0.1:<host port>:<container port>`. The host port starts at the kind's standard port (3306, 5432, 6379, 1025 and 8025) and moves up past busy ports, the `sites.basePort` range and the router port.
- **No credentials** go in the file, so no `.env` secret is copied (Q3).
- **The result** carries `env: { key, value }[]`: the `.env` lines to use, shown with Copy. {brand} doesn't write them. Mailpit's web UI is a loopback URL, which opens.

**Stopping:**
- `sites.stopOnQuit` on: the close hook spawns `compose stop <services>`, detached and unreferenced, for the services {brand} started this session (tracked in memory). It never stops containers the user started in a terminal.
- After a core crash, running services simply show as running.

### 3.5 Home and the palette (13.12, SITES-14)

**The Home section `sites`** (order 35, after Servers' 30):
- It shows running sites (main and branch) as row cards (`HomeCard` `layout: 'row'`) and is hidden when none run.
- A card has the name, a state pill, the URL, and these actions: Open in browser, and Stop (in the actions slot).
- Clicking the card runs `sites.openSite`. The section's count is the number running, and its link opens the applet.

**Palette verbs** (they show only with an active Project):

| Command | Verb phrase | Needs | Does |
|---|---|---|---|
| `sites.startSite` | "start site" | `{ applet: 'sites', kind: 'site' }` | starts the environment's linked site |
| `sites.openSiteUrl` | "open site" | same | opens its URL (choice 6) |
| `sites.runBranchNamed` | "run branch" + argument "branch name" | same | opens the Run branch dialog pre-filled through `prefill` (`composables/branch.ts:95`), with the branch run through `parseRef`. Never in the catalogue |

**Hand-offs from the site view**, each guarded by `commands.exists` and hidden when missing:
- **Open database** (`sites.header.openDatabase`):
  - a branch on MySQL, MariaDB or Postgres: `database.openConnection` with `targetId: branch.database.connectionId` and `payload.database`;
  - a SQLite branch: `connections.quickConnect { url: branch.database.file }`;
  - a main site: `database.openEnvironmentConnection` for its environment.
- **Tinker here** (`sites.header.tinker`): `code.newScratchpad` with `payload.siteId` for a branch site. A main site sends its environment, whose `{ "target": "sites" }` resolves.
- **The branch's runs on the timeline:** `shell.openTimeline` (`sites.branch.line.timeline`).

### 3.6 `code` (13.13) and `database` (13.14), kept small

**13.13, in `code`'s lane (approved amendment):**
- **Core:**
  - `environmentTarget` (`code/targets.ts:85-114`) answers `{ "target": "sites" }` with `resolveSiteTarget({ projectId, environmentKey })`.
  - `planRun` answers `{ kind: 'site', siteId }` with `resolveSiteTarget({ siteId })`.
  - A null answer is `targetInvalid` with the new problem `noSite`.
  - `ResolvedTarget.local` gains `env?: Record<string, string>`, and `localRunner` uses `target.env ?? childEnv()`. `MIN_PHP` still applies.
- **App:**
  - `code.newScratchpad` reads `payload.siteId` into a `site` target choice.
  - `runParams` sends `target: { kind: 'site', siteId }`.
  - `TargetChip` shows "Site" with the scratchpad's name. The `sites` app sends `name: 'Tinker: <branch>'`.

**13.14, in `database`'s lane (approved amendment):**
- The connections feature registers `database.openConnection` (hand-off kinds `database/connection`).
- It opens the target connection (`openConnection`), and with `payload.database` sets the tab set's database before the explorer follows. That is the `switchDatabase` path, whose `sessions.configure` → `useDatabase` quotes the name.
- An unknown database shows the explorer's existing error.

## 4. Security

The reviewing-for-security rows (#1 IPC, #2 windows, #3 URLs, #4 HTML, #5 SQL, #6 commands, #7 paths, #8 untrusted files, #9 secrets, #10 dependencies). Each PR answers its rows with file:line. These are the design answers.

| PR | Rows hit | Answer |
|---|---|---|
| 1 contract | #8 | Every new param is a zod schema with bounds. `SitesProjectSectionSchema` is a looseObject with the file's forbidden keys (superRefine as `ProjectFileSchema`) and bounded lists, with the program rule as a refine. No field from a link runs anything: the catalogue changes are two optional strings. |
| 2 recipe core | #6 #7 #8 #9 | **Commands:** argv only, through `commandFor` (the `cmd.exe` rule refuses metacharacters for shims), and placeholders filled only by `fillArgv`. **Approval:** the committed file is untrusted until approved by exact lines (§3.1.2), and the box shows argv as `commandLine` text. **Paths:** `docroot` and relative programs resolve inside the root after realpath. **File reads:** the project file through `readProjectFile`, which confines links. **Writes:** `writeProjectFileSection` only. **Secrets:** no secret keys in `branch.env` (schema), and errors name a key path, never a value. |
| 3 import | #7 #8 #10 | **Files:** each is read no-follow, ≤ 1 MB, and never executed. **YAML:** parsed with an alias cap and unique keys; a parse error is a skipped source, never a thrown core error. **The home folder:** the manager files are read only to match the site's root, and nothing from them is sent or logged. **URLs:** opened only through `isAllowedExternalUrl`. **Dependency:** `yaml` 2.9.1 is ≥ 48 h old and ISC; run `pnpm licenses:check`. |
| 4 egress router | #6 #8 #9 | **Binding:** loopback only, with `Host` routing to running sites' ports on `127.0.0.1`. Absolute-form and asterisk-form get 400, `CONNECT` 405, and non-WebSocket upgrades 400. Unknown hosts get a static page that never echoes `Host`. **Limits:** headers and timeouts bounded. **Isolation:** the worker imports no `@suite/*` and holds no secret. The router logs nothing about requests. **Tests:** real loopback sockets prove each refusal, and that nothing reaches a second listener on another port. |
| 5 router wiring | #3 #7 | **URLs:** router URLs are `http://<label>.localhost:<port>`, which `isAllowedExternalUrl` already allows (loopback `http:` with a port). **Worktrees folder:** `sites.worktreesFolder` is resolved, absolute, existing, and outside the Project folder, checked at plan time. |
| 6 health and app log | #6 #7 #9 | **Fix commands:** {brand}-built argv only (composer, the package manager's frozen install). **`.env.example` → `.env`:** O_EXCL, no-follow, inside the root, `0600`. **The app log:** `O_NOFOLLOW`, a regular file, the folder's realpath checked, pages capped, never copied, never logged, and shown as text. **`migrate:status`:** its output is reduced to a count and dropped, and the probe runs after `execute` approval. **The SQLite grant:** granted only for the file the run created inside the worktree (the `files.ts` confinement), held by the branch site. |
| 7 services core | #6 #7 #8 #9 | **Commands:** argv only (`execFile`), service names validated against `config`'s list, and the compose file confined to the site folder. **The override:** written by {brand} with JSON-quoted values, under `<dataDir>`. **Ports:** loopback only, or an explicit `allowLan` after the UI showed the ports. **Output:** `config` output (interpolated secrets) stays in memory and is never logged or returned. stderr shown on failure is the last 20 lines, ≤ 4 KB, with URL credentials redacted, shown in the panel only. Logs are one-shot reads, never files. **Tests:** the docker CLI is faked. |
| 8 generated compose | #7 #9 | **The file:** under `<dataDir>/sites/<siteId>/compose/`, `0600`, holding no credentials and nothing from `.env` except the database name (not secret), which the dialog shows before writing. **Ports:** `127.0.0.1` only. |
| 9–11 UI | #3 #4 #9 | **Display:** plans, commands, logs and container output are text (no `v-html`). **Opening URLs:** through `shell.openExternal` → `isAllowedExternalUrl`. **No values:** the renderer never builds argv for the core to run without approval (personal processes go through the core's approval box), and never receives `.env` values (the env lines it shows are generated, non-secret values). **Links:** `sites.runBranchNamed` passes the typed branch through `parseRef`. |
| 12 code | #6 #7 | **Running PHP:** the site resolver's `{ php, cwd, env }` comes from the core's own records (a detected or approved PHP), and `code`'s runner keeps its argv. **`siteId`:** from a link it is only an id; a missing site is `noSite`. |
| 13 database | #5 | **The database name** from the payload is used only through `sessions.configure` (`useDatabase` quotes it per dialect). No SQL is built from it in the app. |

**Every network host is in the egress ledger:**
- Phase 2's core sockets are loopback only: the router, readiness and port probes, and the database check.
- `git fetch`'s host was ledgered by 13.7.
- Composer, npm and image registries are reached by the user's own tools (D9), and the services panel names the images before `up`.
- `test:egress` must still show no `sites` host outside loopback.

## 5. PRs in order

Sizes: S < 1 day, M about 1 day. Four workers at most. Every PR branches from `origin/dev` and opens against `dev`.

| # | PR (branch) | WP | Depends on | Lane (owns · may touch) | Size |
|---|---|---|---|---|---|
| 1 | Contract 2.28.0 (`contracts/sites-phase-2`) | 13.6 + 13.11 | — | `packages/contracts/**`, `packages/mock-core/src/applets/sites/**`, `packages/mock-core/src/fixtures/scenarios.ts`, `test/contract/sites.contract.ts` · core compile fixes (`applets/sites/view.ts` `directUrl`, stubs), app compile fixes, `mock-core/test/**` | M |
| 2 | Core: recipe layers, approval, get and save (`wp/sites-13.8a-recipe`) | 13.8 | 1 | `packages/core/src/applets/sites/**`, `packages/core/test/sites/**` · `store/types.ts` (the processes JSON type) | M |
| 3 | Core: recipe import and other tools (`wp/sites-13.8b-import`) | 13.8 | 2 | same · `packages/core/package.json`, `pnpm-lock.yaml` | M |
| 4 | Egress: the loopback router on a worker (`wp/sites-13.9a-router`) | 13.9 | 1 | `packages/egress/**` · `apps/desktop/electron.vite.config.ts` (`router-worker` input), `apps/desktop/test/builder-config.test.mjs`, `e2e/manual-checks.yaml` | M |
| 5 | Core: router wiring, URLs, worktrees folder (`wp/sites-13.9b-router-core`) | 13.9 | 4, 2 | sites core and tests | S |
| 6 | Core: health ladder, fixes, Laravel log, SQLite grant (`wp/sites-13.9c-health`) | 13.9 | 2 | sites core and tests · `packages/core/src/files/index.ts` (import only) | M |
| 7 | Core: services through Compose and Sail (`wp/sites-13.10a-services`) | 13.10 | 1 | sites core and tests, `packages/core/src/containers/**` (new) · `packages/core/src/applets/code/{docker,detect}.ts`, `code/runners/docker.ts` and their tests (imports only) | M |
| 8 | Core: generated services (`wp/sites-13.10b-generated`) | 13.10 | 7 | sites core and tests | S |
| 9 | UI: Recipe tab and personal processes (`wp/sites-13.12b-recipe-ui`) | 13.12 | 1 | `packages/app/src/applets/sites/**`, `packages/app/test/browser/sites-recipe.spec.ts`, `e2e/specs/sites-recipe.spec.ts`, `e2e/pages/sites.ts` | M |
| 10 | UI: Services tab, health ladder, app log, URLs (`wp/sites-13.12c-services-ui`) | 13.12 | 1 | same, `packages/app/test/browser/sites-services.spec.ts` | M |
| 11 | UI: Home section, palette verbs, hand-offs (`wp/sites-13.12d-home`) | 13.12 | 1 | same, `packages/app/test/browser/sites.spec.ts` | S |
| 12 | `code`: the `sites` target and `siteId` (`wp/code-13.13-site-target`) | 13.13 | 1 | `packages/core/src/applets/code/**`, `packages/app/src/applets/code/**` and their tests | S |
| 13 | `database`: `openConnection` with `database` (`wp/database-13.14-open-database`) | 13.14 | 1 | `packages/app/src/applets/database/features/connections/**` and its tests | S |

**Waves:**
- **Wave 0:** PR 1 alone.
- **Wave 1:** PR 2, PR 4, PR 7 and PR 9.
- **Wave 2:** PR 3 (after 2), PR 5 (after 4 and 2), PR 6 (after 2) and PR 10.
- **Wave 3:** PR 8 (after 7), PR 11, PR 12 and PR 13.

PRs 9–11 build against the mock, so they don't wait for the core. PRs 2, 3, 5, 6, 7 and 8 share `applets/sites/service.ts`; the order above keeps at most two of them open on it at once.

### PR 1 — Contract 2.28.0 (13.6, with 13.11)

**Files:**
- Create `packages/contracts/src/applets/sites/{recipe,services}.ts`.
- Modify `applets/sites/{sites,methods,index}.ts`, `settings.ts`, `handoffs.ts`, `applets/code/targets.ts`, `version.ts` and `__tests__/{schemas,catalog,settings,handoffs}.test.ts`.
- Modify `applets/sites/__tests__/sites.test.ts`, `__tests__/handoff-samples.ts`, mock-core sites and `test/contract/sites.contract.ts`.

**Interfaces (produces):**
- `SitesProjectSection`, `SitesProjectSectionSchema`, `RECIPE_SOURCE_KINDS`, `RecipeSource` (`{ kind, file, used: string[], skipped: string[] }`), `SitesRecipeState`, `SitesRecipeSuggestion` (§3.1).
- `SERVICE_KINDS` and `ServiceKind`, `ContainerRuntimeState`, `SiteService`, `SiteServicePort`, `SiteServices` (§3.4).
- `Site.directUrl: string | null`.
- `Site.recipe: { state: 'ok' | 'absent' | 'invalid' | 'noProject'; approval: 'notNeeded' | 'needed' | 'approved' }`.
- `sites.update`'s process patch entries gain `run?: SiteArgv | null` and `port?: boolean`. New personal keys follow the key rule, ≤ 16.
- `SiteCheck.action: 'composerInstall' | 'packagesInstall' | 'copyEnvExample' | null`. `SITE_CHECK_IDS` in ladder order: `folder, windowsPath, php, node, vendor, nodeModules, env, appKey, appUrl, port, router, localhostNames, database, migrations, processes`.
- `SITE_PROBLEMS` adds `appKeyMissing, wslPath, routerPortInUse, localhostNotResolved, migrationsPending, notRunning`.
- `SITES_REASONS` adds `noProject, noProjectFile, readOnlyLog, noComposeFile, containerRuntimeDown, unknownService, lanPorts`.
- `APP_LOG = 'app'`.
- **Methods:**

| Method | Params → result | Impl |
|---|---|---|
| `sites.recipe.get` | `bySite` → `SitesRecipeState` (`{ state, section, error: { path, message } \| null, approval, commands: string[] }`) | `'13.8'` |
| `sites.recipe.suggest` | `bySite` → `SitesRecipeSuggestion` | `'13.8'` |
| `sites.recipe.save` | `{ siteId, section }` → `Site` | `'13.8'` |
| `sites.services.list` | `bySite` → `SiteServices` | `'13.10'` |
| `sites.services.start` | `{ siteId, services?: string[] (≤ 32), allowLan?: true }` → `SiteServices` | `'13.10'` |
| `sites.services.stop` | `{ siteId, services?: string[] }` → `SiteServices` | `'13.10'` |
| `sites.services.add` | `{ siteId, kinds: ServiceKind[] (1–4, unique) }` → `{ services: SiteServices; env: { key: string; value: string }[] }` | `'13.10'` |
| `sites.services.logs` | `{ siteId, service, tail?: 1–2000 }` → `{ lines: string[]; truncated: boolean }` (≤ 1 MB UTF-8) | `'13.10'` |
| `sites.checks.fix` | `{ siteId, action }` → `{ process: ProcessKey \| null }` | `'13.9'` |

- `sites.checks` params gain `migrations?: boolean`.
- Settings `sites.routerPort` `int(80, 65_535).default(8180)`, `sites.worktreesFolder` `z.string().max(1024).default('')` (in `NON_PORTABLE_SETTINGS`), and `sites.containerRuntime` `z.enum(['auto', 'docker', 'podman']).default('auto')`.
- `code.newScratchpad`'s payload gains `siteId: z.string().min(1).max(64).optional()`. `database.openConnection`'s payload gains `database: z.string().min(1).max(128).optional()`.
- `CodeRunTarget` gains `{ kind: 'site'; siteId: string }`, and `CodeEnvironmentProblem` gains `'noSite'`.
- Catalogue methods 220 → 229, settings 61 → 64.

- [ ] **Step 1: write the failing tests.**
  - `sites.test.ts`:
    - the section parses the design's §4.3 example plus `node`;
    - it refuses a `-x` program, a NUL, 17 processes, `docroot: '../x'`, `services.start` with `a b`, a `password` key at any depth, and a secret `branch.env` key;
    - `sites.services.add` refuses `kinds: []` and duplicates;
    - the `SITE_CHECK_IDS` order is pinned.
  - `catalog.test.ts`: length 229, with the nine methods in `SPEC_METHODS`.
  - `settings.test.ts`: the three defaults, `SETTING_KEYS` length 64, and `worktreesFolder` in `NON_PORTABLE_SETTINGS`.
  - `handoffs.test.ts`: `siteId` and `database` parse; an empty `database` is refused.
  - `schemas.test.ts`: the version is `2.28.0`.
- [ ] **Step 2: run them and see them fail.**
  - Run: `pnpm test:unit packages/contracts`.
  - Expected: FAIL on the new cases.
- [ ] **Step 3: implement the schemas and the version bump.**
  - Core stubs answer `UNSUPPORTED` naming the WP.
  - `view.ts` sets `directUrl` to today's `url`, and `recipe` to `{ state: 'absent', approval: 'notNeeded' }`.
- [ ] **Step 4: the mock (13.11).** Implement the nine methods and the check changes in `mock-core/src/applets/sites/`, with a new `recipe.ts`, a new `services.ts` and handler files that the glob picks up.
  - `?scenario=sites`: shop has a project-file recipe with a manual `horizon` and `approval: 'needed'`, compose services `mysql`, `redis` and `mailpit`, runtime `ready`, and an `app` log streaming lines. blog has no compose file. The shop URL is `http://shop.localhost:8180`, with `directUrl` on loopback.
  - New scenario `sitesNoDocker`: runtime `notInstalled`.
  - `checks.fix` plays a `task-vendor` task that streams log lines and stops with exit 0.
- [ ] **Step 5: contract cases** in `test/contract/sites.contract.ts`, each `mockOnly` until its core PR:
  - recipe get, save and get on a Project folder with a project file (`'13.8'`);
  - suggest on a folder with `composer.json` `scripts.dev` (`'13.8'`);
  - services list on a folder with no compose file: `source.kind === 'none'` (`'13.10'`);
  - `checks.fix copyEnvExample` creates `.env` and refuses when it exists (`'13.9'`);
  - `logs.read { process: 'app' }` on a Laravel fixture, and `logs.clear` `readOnlyLog` (`'13.9'`).
- [ ] **Step 6: run them and see them pass.**
  - Run: `pnpm test:unit packages/contracts packages/mock-core`, and `pnpm exec vitest run test/contract/sites.contract.ts` (mock target).
  - Expected: PASS.
- [ ] **Step 7: commit.** Open the PR, and tell the coordinator so they can write the 02 §5 note.

### PR 2 — Core: recipe layers, approval, get and save (13.8a)

**Files:**
- Create `applets/sites/recipe/{section,layers,approval}.ts` and `handlers/recipe.ts`.
- Modify `detect.ts` (`processTemplates` takes the recipe), `view.ts:107` (origin), `service.ts` (`approveStart` asks the recipe box), `records.ts` (`withPatches` keeps `run`/`port`), `branches/recipe.ts` (uses the contract's `branch` schema), `branches/create-plan.ts` (the box lines gain the process lines; the main key is recorded on approval).
- Tests: `test/sites/recipe-{section,layers,approval}.test.ts` and `branch-recipe.test.ts`.

**Interfaces:**
- `readSitesSection(file: ProjectFile | null): { state: 'ok' | 'absent' | 'invalid'; section: SitesProjectSection | null; error: { path: string; message: string } | null }`.
- `layeredTemplates(detected: ProcessTemplate[], section: SitesProjectSection | null, personal: Record<ProcessKey, PersonalProcess>, platform): (ProcessTemplate & { origin: SiteProcess['origin'] })[]`, where `PersonalProcess` is the record's `{ run?: string[]; port?: boolean }` for a key.
- `recipeLines(templates): string[]`.
- `recipeApproval(lines, key: { name: string; program: string }, store): 'notNeeded' | 'needed' | 'approved'`.
- `ensureRecipeApproved(lines, key, ctx: ProgramContext, deps): Promise<void>`.

- [ ] **Write the failing tests:**
  - `recipe-section.test.ts`: valid, absent and invalid (error path `sites.processes.web.run.0`).
  - `recipe-layers.test.ts`:
    - the file replaces `web`'s argv; `null` removes `queue`;
    - a personal `run` beats the file; `start: 'manual'` gives `enabled: false`;
    - `port: true` gives readiness `port`;
    - the recipe's `php` beats `composer.json`;
    - a `docroot` outside the root is refused.
  - `recipe-approval.test.ts`:
    - detected-only gives `notNeeded`;
    - the first start asks once; a second start doesn't ask;
    - a changed token asks again (a `git pull`, Review focus 3);
    - a decline gives `PROMPT_CANCELLED`, and nothing is spawned (fake supervisor);
    - a branch site uses its main site's key;
    - an approved branch-run box records the main key.
  - `branch-recipe.test.ts` still passes with the contract schema.
- [ ] **Implement it.** Then run `pnpm test:unit packages/core/test/sites/recipe-section.test.ts packages/core/test/sites/recipe-layers.test.ts packages/core/test/sites/recipe-approval.test.ts packages/core/test/sites/branch-recipe.test.ts packages/core/test/sites/branch-plan.test.ts`. Expected: PASS.
- [ ] **`handlers/recipe.ts`:** `sites.recipe.get` and `sites.recipe.save` (§3.1.4). Drop `mockOnly: '13.8'` from the get and save contract case, and run it against the core.
- [ ] **Commit.**

### PR 3 — Core: recipe import and other tools (13.8b)

**Files:**
- Create `applets/sites/recipe/import/{composer,herd,lerd,sail,ddev,node}.ts`, `recipe/suggest.ts`, `managers.ts`.
- Modify `handlers/recipe.ts` (`suggest`) and `detect.ts` (fills `managers`).
- Fixtures: `test/sites/fixtures/import/**`.
- Add `yaml` `^2.9.1` to `packages/core/package.json`, by editing `package.json` and running `pnpm install` (never `pnpm --filter add`).

**Interfaces:**
- `suggestRecipe(root: string, facts: SiteFacts, personal, read): Promise<SitesRecipeSuggestion>`.
- Each importer is `(root, read) => Promise<{ section: Partial<SitesProjectSection>; source: RecipeSource } | null>`.
- `detectManagers(root, home, platform, read): Promise<SiteDetection['managers']>`.

- [ ] **Write the failing tests,** one per importer:
  - Laravel 12's `composer.json` `dev` line gives `web`, `queue` and `vite`; `pail` is skipped (`appLog`), and a `npx` command is skipped (`downloads`);
  - a shell `&&` is skipped (`needsShell`);
  - `setup` keeps `storage:link` and skips `migrate`;
  - `herd.yml` `php: "8.3"` gives `8.3.*`;
  - Sail's compose file gives `start` without `laravel.test`;
  - `.ddev/config.yaml`; `mise.toml` and `.tool-versions` give `node`;
  - a 2 MB file, a link and malformed YAML are skipped, not thrown;
  - managers: Lerd's `sites.yaml` matches by realpath; a `javascript:` URL is dropped.
- [ ] **Implement it, and run the new files.** Drop `mockOnly` from the suggest contract case. Run `pnpm licenses:check`.
- [ ] **Commit.**

### PR 4 — Egress: the loopback router on a worker (13.9a)

**Files:**
- Create `packages/egress/src/router/{proxy,pages,worker,client,resolve}.ts`.
- Modify `src/index.ts` and `src/testing/recorder.ts` (`*.localhost` lookups), plus `tsconfig.json` (`allowImportingTsExtensions`, as `driver-sqlite`).
- Tests: `test/router.test.ts`, `test/router-worker.test.ts`, `test/resolve.test.ts`.
- Modify `apps/desktop/electron.vite.config.ts` (the `router-worker` input) and its builder-config test.
- Modify `e2e/manual-checks.yaml` (the resolution table, per OS).

**Interfaces:** §3.2's API.

- [ ] **Write the failing tests** in `router.test.ts`, with real loopback sockets on port 0:
  - it proxies `GET /x?y` to a route's upstream with `Host` kept and the `X-Forwarded-*` headers set;
  - it streams a 50 MB upload without buffering (the memory delta stays below 32 MB);
  - unknown `Host`, `Host: evil.example`, `Host` with the wrong port, and no `Host` (HTTP/1.0) each get 404 or 400, and the upstream sees no request;
  - `GET http://127.0.0.1:<upstream>/` (absolute-form) gets 400, and `CONNECT` gets 405 with the socket closed. A second listener on another port proves nothing reached it;
  - a stopped route gets 503 with the page's link, and the page never contains the request's `Host`;
  - an upstream that refuses gets 502; one that never accepts gets 504 after 5 s (fake timers where possible);
  - a WebSocket upgrade echoes frames both ways; `Upgrade: h2c` gets 400;
  - headers over 16 KiB get 431;
  - a busy port gives `routerPortInUse`;
  - `[::1]` is bound when it is available.

  `router-worker.test.ts`: the worker starts from `worker.ts`, `setRoutes` takes effect, `close` frees the port, and a crash fires `onExit`.

  `resolve.test.ts`: `resolvesToLoopback` refuses `example.com`, is true only when every address is loopback (fake lookup), and is false after 2 s.
- [ ] **Implement it, and run the three files.**
- [ ] **Add the rollup input,** and a test that the built output has `router-worker.js`.
- [ ] **Commit.**

### PR 5 — Core: router wiring, URLs, worktrees folder (13.9b)

**Files:**
- Create `applets/sites/router.ts` (`createSiteRouter(deps)`: lazy start, routes from running sites, restart on a setting change, restart backoff, close hook, `state(): { state: 'stopped' | 'listening' | 'portInUse' | 'failed'; port: number }`) and `router-pages.ts` (localised page text via `withBrand`).
- Modify `view.ts` (`url` and `directUrl`), `branches/plan-common.ts` (the router port from the setting), `branches/create-plan.ts` (`noRouter` only when not listening), and `branches/names.ts` (`worktreesFolder`).
- Tests: `test/sites/router.test.ts` (with a fake `startLoopbackRouter`) and `branch-names.test.ts`.

- [ ] **Write the failing tests:**
  - the routes follow `sites.state` (running gives its port; stopped gives `port: null`);
  - a branch gets `<branch>.<slug>.localhost`;
  - `url` is the router URL only while listening, and `directUrl` is always loopback;
  - a routerPort change restarts the router;
  - five crashes give `failed`;
  - `noRouter` appears only when not listening;
  - `worktreesFolder` set, relative, missing, or inside the Project gives the path, or a refusal at plan time.
- [ ] **Implement it, and run the files.** Extend `serve.integration.test.ts`: a running plain site answers through `http://127.0.0.1:<routerPort>/` with `Host: <slug>.localhost:<routerPort>`.
- [ ] **Update `e2e/specs/sites-branch.spec.ts`'s router step** (written, not run).
- [ ] **Commit.**

### PR 6 — Core: health ladder, fixes, Laravel log, SQLite grant (13.9c)

**Files:**
- Modify `checks.ts` (the rungs of §3.3).
- Create `health/{windows,app-key,migrations,localhost}.ts`, `tasks.ts` (supervisor slots with no restart), `app-log.ts`.
- Modify `logs.ts` (read-only external sources), `handlers/{sites,logs}.ts` (`checks.fix`, `migrations`, `app`), and `branches/steps.ts` (`savedGrantsOf(services).grant('database', [file])` after the SQLite step).
- Tests: `test/sites/{checks,tasks,app-log}.test.ts`.

- [ ] **Write the failing tests:**
  - `checks.test.ts`:
    - the row order is pinned;
    - `appKey` empty gives `appKeyMissing` with no action;
    - `.env.example` only gives `action: 'copyEnvExample'`;
    - `windowsPath` under `\\wsl$\` (platform win32);
    - the `migrations` rung runs only with `migrations: true`, counts `Pending` and returns no output;
    - a 15 s hang gets killed (fake runner);
    - `localhostNames` is cached;
    - `router` is skipped while nothing runs.
  - `tasks.test.ts`:
    - `composerInstall` spawns `composer install --no-interaction` as `task-vendor` and never restarts;
    - `copyEnvExample` refuses when `.env` exists, and refuses a `.env` link.
  - `app-log.test.ts`:
    - it follows `laravel.log`, and switches to the newer `laravel-2026-10-23.log`;
    - a truncate sends `reset`;
    - a link to a file outside, a FIFO and a `storage/logs` link outside the root are each refused without blocking;
    - a 3 GB sparse file reads one page only;
    - `clear` gives `readOnlyLog`.
  - `branch-steps.test.ts`: the SQLite step grants that file only.
- [ ] **Implement it, and run the files.** Drop the `'13.9'` `mockOnly` tags from the contract cases.
- [ ] **Commit.**

### PR 7 — Core: services through Compose and Sail (13.10a)

**Files:**
- Create `packages/core/src/containers/{runtime,compose}.ts` (moved from `code/docker.ts`, extended with podman, known paths and the states), `applets/sites/services/{detect,override,service}.ts`, and `handlers/services.ts`.
- Modify `code/docker.ts`, `code/detect.ts` and `code/runners/docker.ts` (imports only).
- Tests: `test/sites/services-{runtime,detect,override,service}.test.ts`, plus `packages/core/test/sites/fakes/docker.ts`, a fake `docker` CLI keyed by argv. Docker is down on this machine.
- `test/sites/services.integration.test.ts`: written, run only in the dev run (Docker).

**Interfaces:**
- `containerTool(setting, locate, run): Promise<ContainerRuntimeState & { argv: string[] | null }>`.
- `composeFileOf(root, section, dataDir): Promise<{ kind; file; sail } | null>`.
- `loopbackOverride(config, version): { file: string; ports: SiteServicePort[] } | 'notNeeded' | 'unsupported'`.
- `sitesServices(deps)` with `list`, `start`, `stop` and `logs`.

- [ ] **Write the failing tests:**
  - `services-runtime.test.ts` (Review focus 5): docker with its daemon down gives `daemonDown`; podman only gives `tool: 'podman'`; no tool gives `notInstalled`; a failing compose plugin gives `noCompose`; Compose 2.20 gives `loopbackOnly: 'unsupported'`.
  - `services-detect.test.ts`: the recipe's compose path beats the root file; a path outside the root is refused; Sail is recognised and `laravel.test` excluded.
  - `services-override.test.ts` (Review focus 1):
    - Sail's `${FORWARD_DB_PORT:-3306}:3306` (from `config --format json`: no `host_ip`) gives an override with `host_ip: "127.0.0.1"` and `published: "3306"`, passed as a second `-f`;
    - `127.0.0.1:` ports give `notNeeded`;
    - unsupported Compose refuses `start` with `lanPorts` unless `allowLan` is set.
  - `services-service.test.ts`:
    - the argv for list, start, stop and logs is exact;
    - an unknown service is refused before any command;
    - `config` output is never in the result or the logger (spy);
    - stderr on failure is capped at 20 lines and 4 KB, with credentials redacted;
    - `stopOnQuit` stops only the services started here, detached.
- [ ] **Implement it, and run the files** plus `code`'s existing docker and detect tests (unchanged behaviour). Drop the `'13.10'` `mockOnly` tag from the services list case.
- [ ] **Commit.**

### PR 8 — Core: generated services (13.10b)

**Files:** create `services/generate.ts`; modify `handlers/services.ts` (`add`). Test: `test/sites/services-generate.test.ts`.

- [ ] **Write the failing tests:**
  - `add(['mysql', 'mailpit'])` writes the expected YAML (`0600`), with `127.0.0.1` ports past a busy 3306, and returns the env lines;
  - no `.env` value except a plain `DB_DATABASE` appears in the file;
  - adding `redis` later keeps the earlier services;
  - `list` then reports `source.kind: 'generated'`.
- [ ] **Implement it, run the file, and commit.** List the pinned image tags in the PR.

### PR 9 — UI: Recipe tab and personal processes (13.12b)

**Files:**
- `stores/ui.ts` (the `recipe` tab).
- Create `components/SiteRecipe.vue`, `components/RecipeProcessRow.vue` and `composables/recipe-form.ts` (`toForm`, `fromForm` keeping unknown keys, `formErrors` with `SitesProjectSectionSchema`; as `deploy`'s `recipe-form.ts`).
- Modify `SiteSettings.vue` (Add a process, edit a command, remove; personal, through `sites.update`), `SitesEmpty.vue` (the unknown kind's **Add a process**), and locales.
- Tests: `__tests__/recipe-form.test.ts`, browser `sites-recipe.spec.ts`, e2e `sites-recipe.spec.ts` (written, not run).

**Test ids:**
- the tab: `sites.tabs.recipe`;
- the recipe: `sites.recipe.state`, `.approval`, `.suggestion.source.<kind>`, `.process.<key>.run`, `.process.<key>.port`, `.process.<key>.start`, `.process.<key>.remove`, `.addProcess`, `.php`, `.node`, `.docroot`, `.services.compose`, `.services.start`, `.branch.database`, `.branch.setup`, `.branch.build`, `.branch.env.<key>`, `.save`;
- settings: `sites.settings.addProcess`, `sites.settings.process.<key>.run`, `sites.settings.process.<key>.remove`;
- the empty state: `sites.empty.addProcess`.

- [ ] **Write the failing tests:**
  - `recipe-form.test.ts`: the round trip keeps unknown keys; tokens edit as a list; an invalid entry names its path.
  - The browser spec:
    - with no recipe, the suggestion and its sources show;
    - Save to repository writes and the toast names the file;
    - with no project file, the confirm creates it, then saves;
    - the approval banner shows on shop;
    - a personal process added in Settings appears with origin `personal`;
    - keyboard-only;
    - light and dark screenshots.
- [ ] **Implement it.** Run the unit file, and the browser spec through `check-slot.sh pnpm exec playwright test packages/app/test/browser/sites-recipe.spec.ts --project browser`.
- [ ] **Commit,** with the screenshots in the PR.

### PR 10 — UI: Services tab, health ladder, app log, URLs (13.12c)

**Files:**
- Create `components/SiteHealth.vue` (replaces the checks list in `SiteOverview.vue`), `components/SiteServices.vue`, `components/AddServicesDialog.vue` and `stores/services.ts` (refreshed on open, after actions, and every 5 s while visible).
- Modify `SiteLogs.vue` (the `app` source, with no Clear), `SiteHeader.vue` (`directUrl`; Open uses `directUrl` when `localhostNames` failed), and locales.
- Tests: the unit tests, and browser `sites-services.spec.ts`.

**Test ids:**
- the ladder: `sites.health.<check>`, `sites.health.<check>.action`, `sites.health.migrations`;
- services: `sites.tabs.services`, `sites.services.runtime`, `sites.services.source`, `sites.services.<service>`, `sites.services.<service>.toggle`, `.ports`, `.logs`, `sites.services.startAll`, `sites.services.lanConfirm`;
- adding services: `sites.services.add`, `sites.services.add.kind.<kind>`, `sites.services.add.submit`, `sites.services.env.<key>`, `sites.services.env.copy`;
- the header: `sites.header.directUrl`.

The process picker keeps `sites.logs.process`.

- [ ] **Write the failing tests:**
  - the first failing rung shows its one action; `composerInstall` follows `task-vendor`'s log;
  - Check migrations shows the count;
  - services start and stop, and logs show as text;
  - `sitesNoDocker` shows the plain message with no error toast;
  - the LAN confirmation lists ports before `allowLan`;
  - the Add services dialog shows the env lines with Copy;
  - the `app` log has no Clear;
  - keyboard-only; screenshots.
- [ ] **Implement it, run the spec through the slot, and commit.**

### PR 11 — UI: Home section, palette verbs, hand-offs (13.12d)

**Files:**
- Modify `feature.ts` (`ctx.home.section`), and create `components/home/HomeSites.vue`.
- Modify `composables/commands.ts` (`sites.startSite`, `sites.openSiteUrl` and `sites.runBranchNamed` with verbs; Open database; Tinker here; timeline), `SiteHeader.vue`, `BranchLine.vue`, and locales.
- Tests: the unit tests, and additions to browser `sites.spec.ts`.

**Test ids:** `home.section.sites`, `home.card.site.<siteId>`, `home.card.site.<siteId>.open`, `home.card.site.<siteId>.stop`, `sites.header.openDatabase`, `sites.header.tinker`, `sites.branch.line.timeline`.

- [ ] **Write the failing tests:**
  - Home shows running sites only and hides with none;
  - "run branch feature-x" in the palette opens the dialog pre-filled and runs nothing, and a bad ref shows the dialog's own error;
  - Open database calls `database.openConnection` with `payload.database` for the MySQL branch (a fake command), `connections.quickConnect` for SQLite, and is hidden without either command;
  - Tinker here sends `payload.siteId`.
- [ ] **Implement it, run the spec through the slot, and commit.**

### PR 12 — `code`: the `sites` target and `siteId` (13.13)

**Files:** core `code/{targets,runs}.ts`, `code/runners/{types,local}.ts`; app `workbench/stores/targets.ts`, `composables/{target,commands}.ts`, `TargetChip.vue`, locales. Tests: `core/test/code/{targets,environments}.test.ts`, the app unit tests.

- [ ] **Write the failing tests:**
  - with a registered fake resolver, `{ "target": "sites" }` resolves to the site's PHP, cwd and env;
  - no resolver or an unknown site gives `targetInvalid` `noSite`;
  - `{ kind: 'site', siteId }` runs with the resolver's env;
  - `newScratchpad` with `payload.siteId` sets the site target, and `runParams` sends it.
- [ ] **Implement it, run the files, and commit.**

### PR 13 — `database`: `openConnection` with `database` (13.14)

**Files:** `features/connections/feature.ts` (registers `database.openConnection`) and `composables/open.ts` (an optional `database`). Tests: their unit tests, and a browser case in the database applet's connections spec.

- [ ] **Write the failing tests:**
  - `database.openConnection { targetId, payload: { database: 'shop_feature_x' } }` opens the connection with the explorer on that database;
  - without `database`, the default;
  - a link with an unknown key is refused by the strict envelope.
- [ ] **Implement it, run the files, and commit.**

## 6. Questions for the maintainer (the build uses the default unless you say otherwise)

| # | Question | Default | Alternative |
|---|---|---|---|
| Q1 | Ports that a project's own compose file publishes on every interface (Sail's default) | {brand} writes an override that rebinds them to `127.0.0.1` (Compose ≥ 2.24.4). With an older Compose, it shows the LAN-reachable ports and starts only after the user confirms | Run the file as written, with a warning |
| Q2 | "Run with Sail" (the app itself in Sail's container, using `APP_PORT`) | Phase 3. Phase 2 starts Sail's services and runs the app natively | A PR after PR 8 that adds a Sail mode to start and stop |
| Q3 | Generated services' credentials | None: MySQL with an empty root password, Postgres with `trust`, bound to `127.0.0.1` only. No secret is written anywhere | A random password per service in `site_secrets` (Phase 3's table) |
| Q4 | The router's bind addresses | `127.0.0.1` and `[::1]` | `127.0.0.1` only (as the design wrote) |
| Q5 | Lane amendments | Approve: `apps/desktop/electron.vite.config.ts` (the router worker input); `code/docker.ts`'s helpers moving to `packages/core/src/containers/` (imports only in `code`); `packages/core/src/files` used by `sites` for the branch SQLite grant | Keep a copy of the Compose helpers in `sites` (duplication the jscpd gate may flag) |
| Q6 | When the migrations rung runs (it boots the app) | Only when the user presses Check migrations | On every ladder refresh |
| Q7 | The `*.localhost` check | One lookup of a fixed name per core lifetime | A lookup of each site's own name |
| Q8 | `SafetyOrigin 'sites'` | Not added; branch databases stay on `structure` | Add it as a label only |
| Q9 | Personal processes for sites without a Project | Yes: Settings → Add a process, behind the same approval box | Recipes only through a project file |
| Q10 | `sites.worktreesFolder` | Build it now (PR 5, small) | Leave the default location as the only one |

## 7. Requirement coverage

| Requirement | PRs |
|---|---|
| SITES-10 the `*.localhost` router | 1, 4, 5, 10 |
| SITES-11 the project-file recipe, approval and import | 1, 2, 3, 9 |
| SITES-12 services through Compose or Sail | 1, 7, 8, 10 |
| SITES-13 the health ladder and the Laravel log | 1, 6, 10 |
| SITES-14 the Home section and hand-offs | 1, 11, 12, 13 |
| D3, D4, D8, D9, D10 | §3.2; §3.4; §3.1.2; §4; §3.1.5 |

SITES-8 and SITES-9 (run branch, remove, reset) shipped with 13.7 and 13.12a. Phase 3 (13.15 onward) and the fork run's database password are out of scope.

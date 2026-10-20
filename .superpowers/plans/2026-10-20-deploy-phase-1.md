# `deploy` applet Phase 1 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** the plan for Superset task ROB-146. WP 15.1 (the contract) is its own PR, `contracts/deploy-phase-1`, with this file. WP 15.2 is built on `wp/15.2-deploy-runner` once the contract merges.

**Goal:** Phase 1 of the deploy applet design (`docs/superpowers/specs/2026-10-20-deploy-applet-design.md`, §2.1, DEPLOY-1 to DEPLOY-14): deploy a Project environment to its linked Server with zero downtime (or a plain script), watch it, cancel it, roll it back, and see it in the Project timeline.

**Architecture:** The core drives detached stage scripts on the server over `@suite/ssh` (§3.1, D2). WP 15.2 builds the runner: a pure script builder, the start/follow/cancel/attach protocol, a stream parser, the server-side masking filter and the Laravel pretend helper. WP 15.3 builds the service on top: recipe, targets, checks, plans and approvals, run records, timeline and notifications. The renderer (15.5) talks only to `deploy.*` and never sees a secret or a `.env` value.

**Spec:** the design and the coordinator's approval notes at its end. Decisions D1–D14 stand, except where the coordinator's review of #147 changed D3 (below). This plan doesn't re-open them; the builder's choices it makes are marked **(choice)**.

**D3, as changed by the review of #147 (security):** prepare used to run the recipe's `build` lines on the server before any approval, and `deploy.recipe.save` asks nothing, so a compromised renderer could have run any command on a production Server unprompted. Now nothing in a recipe runs on a Server until main's "Run a program?" box (`main.confirmProgram`, use `deployRecipe`) has approved that exact command list for that Project environment on this machine. Approvals are remembered per environment and recipe hash, so a changed recipe asks again. `deploy.recipe.save` stays unprompted, but its change invalidates the approval. `deploy.start` and `deploy.rollback` refuse with `DEPLOY_TARGET_INVALID` `recipeNotApproved`, the UI then calls `deploy.recipe.approve`, and the core asks main. The single go-live approval after prepare is otherwise unchanged.

---

## 1. Order and parallelism

```
15.1 contract (this PR) ──► 15.2 runner ──────────────┐
                        ├──► 15.3 service (fake runner)┼──► 15.6 e2e, docs, traceability
                        ├──► 15.4 mock scenario ───────┤
                        └──► 15.5 UI (mock) ───────────┘
```

After 15.1 merges, **15.2, 15.3, 15.4 and 15.5 run in parallel.** 15.3 unit-tests against a fake `DeployRunner` (§3 below fixes the seam) and needs 15.2 only for its Docker integration test. 15.5 needs 15.4's scenario only for the browser spec's failure states; the happy paths work against the 15.1 mock. 15.6 starts when 15.2, 15.3 and 15.5 have merged.

## 2. WP 15.1 — Contracts (done in this PR)

**Owns:** `packages/contracts/src/applets/deploy/**`; additions to `applets.ts`, `errors.ts`, `handoffs.ts`, `methods.ts`, `events.ts`, `settings.ts`, `index.ts`, `version.ts`; `packages/mock-core/src/applets/deploy/**`; core stubs `packages/core/src/applets/deploy/handlers/{recipe,targets,runs}.ts`; `test/contract/deploy.contract.ts`.

What it froze, beyond the spec's §3.8 tables **(choices, all additive and named "beyond spec" in the source)**:

| Where | Choice | Why |
|---|---|---|
| `DeployStep.command` | replaces `label`: the recipe line for recipe steps (and `migrate.run`), `null` for built-ins | The UI names built-in steps from its locale by id; the core sends no English |
| Step ids | recipe lines are `<list>:<n>`, numbered **from 1** (`build:2`) | Matches the spec's "failed at 'build 2'" |
| `deploy.run.step { deployId, step }` | a third event, origin-routed like output | The run tab's step list follows without refetching `deploy.runs.get` |
| `DeployCheck.lock?` | the `lock` check carries the owner (with `breakable`) | **Break lock…** needs the owner's `deployId` |
| `DeployRunSummary.commitSubject` | added | The Activity row's text |
| `DeployMigrations.tableMissing` | added | §3.5 "the plan says so" |
| `DeployPlan.kind`, `.ref`, `.releaseId` | added; `commit` and `releaseId` are null for the `script` strategy | The plan panel and the rollback plan show them; a script run fetches nothing |
| `DeployMigrations.status` | `none` also for a rollback (it migrates nothing); `notPreviewed` for `preview: 'none'`, plain PHP and the `script` strategy | |
| `DeployPlan.gates` | **not** added | 15.7 adds it with `ReleaseGateResult` from `review`'s contract |
| `deploy.runs.list.limit` | 1–200, default 50 | Paging |
| `deploy.historyLimit` | 10–10,000, default 200 | |
| Recipe | `repository` and `migrate` are optional (they default from detected facts at deploy time); `migrate: null` turns migrations off; the `script` strategy uses only `steps` and `timeoutMinutes`, and needs at least one step; a URL with any user info is refused; `recipe`, its environments and the section keep unknown keys (Phase 2 adds `site`, `workers`, `servers`), `overrides` is strict | |
| Errors | `DEPLOY_LOCKED` (`DeployLockedData`, `reason: 'locked'`), `DEPLOY_TARGET_INVALID` (`data.reason`, one of `DEPLOY_TARGET_PROBLEMS`); every refusal carries `data.reason` from `DEPLOY_REASONS` (`applets/deploy/errors.ts` maps each reason to its code) | The spec's "shell locale string" for each: there is no shell table of error messages, so 15.5 words the reasons in the deploy locale |
| Plan approval (review) | `DeployPlan.hash` (SHA-256 over the target, ref, commit, release, steps with commands, migration statements and the recipe); `deploy.approve { deployId, planHash }`, deploys and rollbacks alike; a stale hash is `PREVIEW_REQUIRED` `mismatch`; `refreshPlan` makes a new one | The approval covers exactly the plan the user saw |
| Recipe approval (review, D3) | `deploy.recipe.approve`; target problem `recipeNotApproved`; `main.confirmProgram` use `deployRecipe` with `recipe { project, environment, server, commands }`, and main's box lists every line | See D3 above |
| Caps (review) | output events ≤ 64 KiB, `migrations.error` and `DeployCheck.detail` ≤ 4 KiB (all documented as masked but possibly holding a secret: show, never log), plan and run steps ≤ 420, `serverReaches` ≤ 50, `deploy.releases.list` `releases` and `history` as `{ items, truncated }` (200 each) | |
| Names (review) | refs follow git's check-ref-format (`isRefName`, now shared in `packages/contracts/src/git.ts` with `sites`); deploy ids and shared-path segments can't start with `-`; the hand-offs' `deployId` is `DeployIdSchema`; `DeployRunSummary.serverId` | |
| Hand-offs | `deploy.previewMigrations { deployId }` and `deploy.openFailedDeploy { deployId }` final; new `deploy.deploy { ref? }` (workflow 10) and `deploy.openDeploy { deployId }`, both links; `deploy.runSmokeChecks` stays provisional | §3.8 |
| `CONTRACT_VERSION` | 2.16.0 (dev is at 2.14.0 and #145 claims 2.15.0) | 2.15.0 if this merges first |

**Mock (in this PR):** every `deploy.*` method and the three events, in `packages/mock-core/src/applets/deploy/` (handler files split like the core's), plus a `deploy` scenario: Project `shop` with a valid section, a new Server `shop-staging` linked to staging, releases, server history from two other people, two local runs (one failed at `build:2`), a 30-minute-old breakable lock on production, and refs `mock/fail-build` and `mock/fail-health` for the failure paths. shop's existing team floor (`production: { deploy: 'block' }`) stays, so production deploys are refused in the demo; staging works end to end. `linkedServers` moved to `runtime/projects.ts` and the code mock's `hash.ts` to `runtime/hash.ts`, so the two applet mocks share them without importing each other.

**Tests:** `packages/contracts/src/applets/deploy/__tests__/{recipe,runs}.test.ts`, the zod parity lines in `types.test.ts`, `catalog.test.ts` (175 → 193 methods on dev at the merge; settings 58 → 59), `handoffs.test.ts`, `settings.test.ts`, `applets.test.ts`; `packages/core/test/handlers.test.ts` (deploy stubs answer `UNSUPPORTED` naming 15.3); `packages/rpc/src/__tests__/typed.test.ts`; `packages/mock-core/test/every-method.test.ts` and `packages/mock-core/test/deploy/deploy.test.ts`; `test/contract/deploy.contract.ts` (14 cases, all `mockOnly: '15.3'`).

## 3. The 15.2 / 15.3 seam (fixed)

`packages/core/src/applets/deploy/runner/types.ts`, as WP 15.2 builds it. 15.3 codes against exactly this, with a fake `DeployRunner`, while 15.2 is in review. Beside it, 15.2 exports `buildStageScript(input: StageInput): StageScript` (pure, `runner/script.ts`), `createDeployRunner(): DeployRunner` (`runner/runner.ts`), and `deployMetaDir(path)` / `deployRunDir(path, deployId)` (`runner/layout.ts`; the metadata folder is `.<brand.executableName>`, D13).

```ts
export type StageName = 'prepare' | 'activate' | 'rollback' | 'script';

/**
 * The recipe as the service resolved it for one environment: the environment's overrides applied, `repository` and
 * `migrate` defaulted from the Project's facts, and `php` and `healthCheck` as they will run.
 */
export interface ResolvedRecipe {
  repository: string;
  php: string | null;
  keepReleases: number;
  shared: readonly string[];
  build: readonly string[];
  migrate: DeployMigrate | null;
  beforeSwitch: readonly string[];
  afterSwitch: readonly string[];
  healthCheck: DeployHealthCheck | null;
  timeoutMinutes: number;
  steps: readonly string[];
}

/** Everything a stage script inserts. The builder shell-quotes each value; none is trusted to be safe on its own. */
export interface StageInput {
  stage: StageName;
  deployId: string; // DEPLOY_ID_PATTERN
  marker: string; // 32 hex characters, random per stage
  path: string; // the environment's path (DeployPathSchema)
  strategy: DeployStrategy;
  recipe: ResolvedRecipe;
  environmentKey: string;
  branch: string;
  ref: string; // prepare and script: what to deploy (a branch, tag or SHA); rollback: the release id
  releaseId: string | null; // activate and rollback: the release to switch to
  sha: string | null; // activate: the prepared SHA
  by: string; // who deploys (D12)
  startedAt: string; // the run's start, for the server's history line
  migrationCount: number; // activate: how many migrations the plan showed, for the release's metadata
}

/** A script ready to upload: `text` goes to `<runDir>/<stage>.sh` and runs with `path` as its working directory. */
export interface StageScript {
  stage: StageName;
  deployId: string;
  runDir: string;
  path: string;
  metaDir: string;
  marker: string;
  text: string;
}

export type StageStepState = 'running' | 'ok' | 'failed' | 'skipped' | 'cancelled';

/** How a stage ended (`<stage>.status`, and the log's last event). */
export interface StageOutcome {
  result: 'ok' | 'failed' | 'cancelled' | 'timeout' | 'locked';
  failedStep: string | null;
  exitCode: number | null;
  revertedTo: string | null; // the health check failed and `current` went back to this release
  live: boolean; // `switch` ran and its release stayed live
}

export interface StageMigrations {
  driver: string | null;
  pending: { name: string; statements: { sql: string; bindings: DeployBinding[] }[] }[];
  tableMissing: boolean;
  error: string | null;
}

export type StageEvent =
  | { type: 'step'; id: string; state: StageStepState; at: string; exitCode: number | null }
  | { type: 'release'; releaseId: string; sha: string; previousReleaseId: string | null }
  | { type: 'commits'; commit: DeployCommit; commits: DeployCommit[]; more: number }
  | ({ type: 'migrations' } & StageMigrations)
  | { type: 'output'; stepId: string | null; text: string }
  | { type: 'stage'; outcome: StageOutcome };

/** A release folder's metadata (`<meta>/releases/<id>.json`); null fields for a folder {brand} didn't write. */
export interface ReleaseMeta {
  releaseId: string;
  sha: string | null;
  branch: string | null;
  deployId: string | null;
  by: string | null;
  preparedAt: string | null;
  activatedAt: string | null;
  migrationsRan: number;
}

/** What the server's metadata folder says (deploy.releases.list, lock checks, re-attach). */
export interface ServerDeployState {
  current: string | null; // the release `current` points to (`releases` strategy)
  releases: ReleaseMeta[]; // newest first
  // The owner as DEPLOY_LOCKED reports it (without its `reason`), plus what the server knows.
  lock: (Omit<DeployLockedData, 'reason'> & { pid: number | null; alive: boolean; releaseId: string | null }) | null;
  history: DeployHistoryEntry[]; // newest first, at most DEPLOY_HISTORY_MAX
}

export interface StageHandle {
  pid: number;
  /** Ends after the `stage` event, read from `<stage>.status` when the log lacks it (a hard kill). */
  events: AsyncIterable<StageEvent>;
  /** Log bytes consumed so far: attach's fromOffset after a dropped connection. */
  offset(): number;
  /** TERM to the stage's process group, KILL after 10 s, then cleanup if its trap didn't run. */
  cancel(): Promise<void>;
}

export interface DeployRunner {
  start(input: { session: SshSession; script: StageScript; signal?: AbortSignal }): Promise<StageHandle>;
  attach(input: { session: SshSession; runDir: string; stage: StageName; fromOffset: number }): Promise<StageHandle>;
  read(input: { session: SshSession; path: string; strategy: DeployStrategy }): Promise<ServerDeployState>;
  /** After a hard kill or a discarded plan: removes the run's unfinished release and releases its lock, if it holds it. */
  cleanup(input: { session: SshSession; path: string; deployId: string; releaseId: string | null }): Promise<void>;
}
```

**(choices)**
- The spec's `attach` takes no marker: `start` writes it next to the script (`<run>/<stage>.marker`, mode 600) and `attach` reads it back, so 15.3 stores nothing extra.
- `StageOutcome.result` adds `locked`: the `lock` step found another deploy's lock (exit 75). 15.3 answers `DEPLOY_LOCKED` with the owner from `read()`.
- The `commits` event carries the deployed `commit` itself as well as the commits since the live release (none on a first deploy).
- A stage that never wrote its `stage` event (a hard kill) ends with the outcome from `<stage>.status`, which `cancel()` writes itself after `KILL`; a dropped connection ends the event stream with a retryable `CONNECTION_LOST`, and 15.3 calls `attach` at `offset()`.
- A prepare that ends `ok` keeps the lock as `prepared` for its activate stage, and writes no history line. A discarded plan (`cleanup`) writes none either: nothing ran live.
- 15.3 computes the plan hash from the activate stage's `StageScript.text`, which it builds before approval, and from the `migrations` event.

## 4. WP 15.2 — Core runner and test environment

**Owns:** `packages/core/src/applets/deploy/runner/**`, `packages/core/src/applets/deploy/php/pretend.php`, `packages/core/src/util/shell-quote.ts`, `test/env/php-app/**` with the `php-app` block of `test/env/docker-compose.yml` and the README's PHP app section, `packages/core/test/deploy/**`, `packages/core/test/integration/deploy-runner.integration.test.ts`.

- [ ] **Task 1: `util/shell-quote.ts` and the seam.** `shellQuote(text)` (POSIX single quotes, the name the `suite/no-shell-string` rule trusts) with unit tests (quotes, empty string, NUL refused). `runner/types.ts` as in §3. **(choice)** The code applet's runner keeps its own `shellQuote` until a follow-up switches it (outside this lane).
- [ ] **Task 2: the script builder** (`runner/script.ts`; the static bash library is `runner/stage.sh`, bundled as text with `?raw`). One builder per stage from §3.4's table, sharing a prelude: `set -Eeuo pipefail`, the `DEPLOY_*` variables, the watchdog (`sleep <n>m; kill -TERM -- -$$`), the `TERM`/`EXIT` traps (prepare: remove the unfinished release; all: release the lock if ours, write `<stage>.status`), the event emitter (`printf '\x1e%s\x1f%s\n' marker json`), the step runner (`DEPLOY_STEP=<quoted line>; bash -lc 'cd -- "$DEPLOY_RELEASE" && eval "$DEPLOY_STEP"'` with its output through the mask filter), `lock` (`mkdir` + `owner.json`; a stale prepared lock older than 30 min whose pid is gone is discarded), `fetch` (bare mirror `git clone --mirror`/`remote update --prune`, `rev-parse --verify <ref>^{commit}`, `git log` since the live release's SHA, JSON lines via `git log --format`), `checkout` (`git --work-tree=<release> checkout --force <sha> -- .` with `GIT_INDEX_FILE` in the run folder), `shared` (link each path from `shared/`; copy from the release when `shared/` lacks it, else fail naming it), `php` (`<meta>/bin/php` link first on `PATH` when `recipe.php` is set), `pretend` (pipe `pretend.php` to `php` in the release), `switch` (`ln -sfn releases/<id> .current.tmp && mv -T .current.tmp current`), `health` (`curl --resolve <host>:<port>:127.0.0.1`, retry every 2 s; on failure switch back and re-run `afterSwitch`), `prune` (only `DEPLOY_RELEASE_ID_PATTERN` folders, never current or previous; run folders past the 20 newest), release metadata and the `history.jsonl` line. **Tests (first):** `test/deploy/script.test.ts`: a golden file per stage and strategy (`toMatchFileSnapshot`); every inserted value appears only quoted; a recipe line `'; rm -rf / #` is one step's text; the script parses with `bash -n` (skipped on Windows).
- [ ] **Task 3: the stream parser** (`runner/stream.ts`): bytes → `StageEvent`s; lines split across chunks; a forged marker (wrong marker, missing `\x1f`, bad JSON, unknown type) is output, not an event; output batched per step; `offset()` counts bytes. **Tests:** `test/deploy/stream.test.ts`.
- [ ] **Task 4: the masking filter** (`runner/mask.awk`, run with `-W interactive` on mawk so output isn't held back): the awk program built on the server from `shared/.env` (keys ending in `PASSWORD|SECRET|KEY|TOKEN|PASS|DSN|AUTH`, values of 6+ characters → `****`), values never leaving the server. **Tests:** `test/deploy/mask.test.ts` runs the generated bash + awk locally against a sample `.env` (skipped on Windows): quoted values, `export` lines, `=` in values, a value that appears mid-line, short values untouched.
- [ ] **Task 5: start, follow, cancel, attach, read, cleanup** (`runner/runner.ts`, `runner/read.ts`, `runner/layout.ts`): §3.4's four commands; `tail -c +<offset+1> -F --pid=<pid>`; the status file; cancel = `kill -TERM -- -<pgid>`, `KILL` after 10 s, then `cleanup`; `read` runs one read-only script that prints releases, metadata, `current`, the lock and the last 200 history lines as marker-framed JSON. **Tests:** `test/deploy/runner.test.ts` against a fake `SshSession` (commands recorded and asserted, outputs scripted); `test/deploy/read.test.ts` and `test/deploy/stage.test.ts` run the read script and the `script` strategy with the local bash (skipped on Windows).
- [ ] **Task 6: `php/pretend.php`** (§3.5): PHP 8.1+, no dependencies; boots the release's console kernel, lists pending migrations (missing table → all pending), `pretend()`s each `up()`, emits one `migrations` event (marker from `argv`). **Tests:** `test/deploy/pretend.test.ts` against the code applet's fixture Laravel app on SQLite (copy to a temp folder; skipped without `php`): pending vs ran, missing table, bindings, a migration that throws.
- [ ] **Task 7: test environment** (`test/env/php-app`): add `git` and `curl`; a bare repository `/srv/git/app.git` from the fixture app (with `vendor/` ignored via the fixture's `.gitignore`); a writable `/srv/deploy`; a warm Composer cache (`COMPOSER_CACHE_DIR=/srv/composer-cache` in `/etc/profile.d`); PHP's built-in server on `127.0.0.1:8080` with a router mapping `<id>.deploy.test` to `/srv/deploy/<id>/current/public` (503 with no release). README section. **(choice)** Tests add commits by running `git clone /srv/git/app.git` + commit + push **on the server over SSH**, so no local git is needed.
- [ ] **Task 8: integration** (`test/integration/deploy-runner.integration.test.ts`, `requires php-app`; directly and through `bastion-a`): first deploy creates the layout; second deploy; rollback; prune keeps N; `script` strategy; cancel during `sleep 30`; lock contention and break; a failing step's exit code and tail; health failure switches back; a `.env` secret echoed by a step arrives masked; attach after dropping the session mid-build; migration capture from a commit adding a migration.

## 5. WP 15.3 — Core service and handlers

**Owns:** `packages/core/src/applets/deploy/**` except `runner/` and `php/`; `store/migrations/NNN-deploy.sql` (next free number at merge), `store/sqlite/deploy-runs.ts` (may touch `store/types.ts`, `store/sqlite/index.ts`); `packages/core/test/deploy/service/**`; `test/integration/deploy.integration.test.ts`; flips `test/contract/deploy.contract.ts` to both targets.

- [ ] **Task 1: store.** `deploy_runs` as §3.9 (no marker column: the runner keeps it on the server, §3 above), index `(project_id, environment_key, started_at)`, pruning to `deploy.historyLimit` per Project. Tests: store round trip, cascade on Project delete, `server_id` set null.
- [ ] **Task 2: recipe and targets** (`recipe.ts`, `targets.ts`): read the `deploy` key through the projects service (state, first issue's path), `suggest` from `ProjectFacts` (no network), save through the key-preserving rewrite, resolve overrides and defaults (`ResolvedRecipe`), target problems, effective `deploy` rung via `safety.effectivePolicy`. Tests per problem and per default.
- [ ] **Task 2b: recipe approval** (`recipe-approval.ts`, D3 as changed by the review): `deploy.recipe.approve` resolves the recipe as it will run and asks `main.confirmProgram({ use: 'deployRecipe', name: '', program: <path>, args: [], recipe: { project, environment, server, commands } })` through the core's `askOnce` (`programs/`), keyed by SHA-256 of `['deployRecipe', projectId, environmentKey, <every command line in run order>, repository]`. `deploy.start` and `deploy.rollback` refuse `recipeNotApproved` without it; `deploy.targets.list` reports it last. A saved recipe that changes the list misses the key, so it asks again. Tests: refused before, allowed after, invalidated by a changed line, declined is `PROMPT_CANCELLED`.
- [ ] **Task 3: inspect** (`inspect.ts`): one read-only script over `servers.open(…, 'deploy')`, a check per id with detail and hint; `TOOL_NOT_FOUND` mapping; `repository` runs `git ls-remote` on the server with `GIT_TERMINAL_PROMPT=0` and a timeout.
- [ ] **Task 4: plans and approvals** (`plan.ts`, `approval.ts`): plan from runner events; statements flagged with `runtime/safety`'s classifier per driver; `DeployPlan.hash` = SHA-256 of canonical JSON over the target, ref, commit, release, the activate stage's script text, the steps with their commands, the migration statements with bindings, and the resolved recipe (§3.6); `deploy.approve` compares its `planHash` before asking (`PREVIEW_REQUIRED` `mismatch`); a failed preview adds `noMigrationPreview` and raises the rung to `typed` at least, through `ApprovalRequest.atLeast` (added by the review; 15.3 applies it in `runtime/protection.ts`'s `requireApproval` as one more floor, which the coordinator's lane note for 15.8 already allows); `registerPreview` on delivery and after a cancelled prompt while < 15 min; `requireApproval({ applet: 'deploy', riskClass: 'deploy', target: '<server>:<path>', context, previewHash, summary, link })` with the facts-only summary; `allow` continues straight on; `refreshPlan` re-runs `pretend`. Tests: rung × tag, team floor, expiry and re-registration, hash covers SHA/script/migrations.
- [ ] **Task 5: runs** (`runs.ts`, `service.ts`): start/rollback/approve/cancel/discard (a discard is `cleanup`); events (`run.changed` throttled 4/s, output batched 10/s, `run.step`), watch/unwatch per window; failed tail (last 100 lines, ≤ 16 KiB, redactor); re-attach on `runs.get` and after a core restart (`detached`), reconnect backoff 1–30 s; `DEPLOY_LOCKED` from a `locked` outcome plus `read()`; the core's own timeout 2 minutes past `timeoutMinutes` with no `stage` event (§3.7); lock break on the `write` rung, registering the lock's details as its preview first (production's `write` rung is `preview`, §3.6), then `cleanup` with the owner's id; `runs.log` via `tail -c`. Tests against a fake runner.
- [ ] **Task 6: timeline and notifications** (`timeline.ts`): start and finish entries (`deploy`/`rollback`, `DeployTimelineData`), the three notifications linking `deploy.openDeploy`. Test: no secret keys, ≤ 16 KiB.
- [ ] **Task 7: handlers** replace the three stub files; flip the contract cases; `deploy.integration.test.ts` (Docker) for one deploy through the service.

## 6. WP 15.4 — Mock scenario

The 15.1 mock already implements every method, with the `deploy` scenario above. **(choice)** 15.4 shrinks to what the browser spec still needs from it: environments with no recipe, an invalid recipe (written straight into the fake project file), no Server and several Servers; a `detached` run; and a production environment whose rung is `typed` rather than shop's `block`, for the typed dialog. **Tests:** extend `packages/mock-core/test/deploy/deploy.test.ts`. Size S.

## 7. WP 15.5 — Applet UI

**Owns:** `packages/app/src/applets/deploy/**` (applet, features `targets` and `runs`, locales, README), `packages/app/test/browser/deploy.spec.ts`.

- [ ] **Task 1: applet shell.** `defineApplet({ id: 'deploy', title: 'deploy.title', icon: Rocket, order: 5 })`, ⌥⌘5; sidebar of environments (`deploy.sidebar.target.<envKey>`) with Server, path and last-run dot; the empty states of §4.2; tab types `deploy.target` and `deploy.run`; commands of §4.3 and the hand-off commands (`deploy.deploy`, `deploy.openTarget`, `deploy.openDeploy`, `deploy.openFailedDeploy`, `deploy.previewMigrations`, `deploy.rollback`, `deploy.runChecks`), none of which starts a deploy on arrival; the status bar's rung text.
- [ ] **Task 2: target tab.** A `recipeNotApproved` target shows the recipe's commands and **Review and allow…**, which calls `deploy.recipe.approve` (main's box asks); a `DEPLOY_TARGET_INVALID` `recipeNotApproved` from Deploy does the same. Toolbar; sub-tabs Activity (`deploy.runs.list`, "Show in timeline"), Releases (`deploy.releases.list`, roll back per kept release), Recipe (the form with inline zod validation from the contract schemas, **Save to repository**), Checks (`deploy.inspect`, **Break lock…** from the `lock` check). The `deploy.historyLimit` setting in Settings (drop it from `ALLOWED_GAPS`). Locale strings for `DEPLOY_LOCKED` and `DEPLOY_TARGET_INVALID`.
- [ ] **Task 3: run tab.** Header with state pill and **Cancel** (⌘.; confirm while `migrate` runs); step list (built-ins named from the locale by id, recipe steps by `command`); virtualised log (`role="log"`, ANSI stripped, last 10,000 lines, Copy; polite announcements on step changes only); plan panel (commits, migrations with flags first, steps, server reaches, rung line, **Deploy to …** calling `deploy.approve` with the shown plan's `hash`, **Discard**, **Refresh plan** past `expiresAt` or after `PREVIEW_REQUIRED` `mismatch`); detached state with **Retry**.
- [ ] **Task 4: browser spec** `deploy.spec.ts` (mock, `?scenario=deploy`): empty states, recipe validation and save, a deploy streaming steps, the plan with a destructive flag, the typed dialog, cancel, rollback, a keyboard walk, axe in Graphite and Graphite Light × crisp and soft.

## 8. WP 15.6 — e2e, docs, traceability

**Owns:** `e2e/specs/deploy.spec.ts`, `e2e/pages/deploy.ts`, `e2e/seed/deploy.ts` (`requires: ['php-app']`), `e2e/manual-checks.yaml` entries, `docs/site/deploy/*.md`, the roadmap entry, `e2e/TRACEABILITY.md` rows for DEPLOY-1 to DEPLOY-14.

- [ ] The six e2e scenarios of spec §5 (written, never run in the branch; the daily dev run runs them).
- [ ] Manual checks: a real git host with a deploy key, nginx + PHP-FPM through a switch under a request loop, a real `npm ci && npm run build`, closing the laptop mid-deploy, the Windows run.
- [ ] User docs: recipe reference, checks and fixes, rollback, what the server keeps.

## 9. Test files per WP

| WP | Unit | Contract | Browser | e2e | Integration (Docker) |
|---|---|---|---|---|---|
| 15.1 | contracts `deploy/__tests__/*`, catalog/types/hand-offs/settings, core `handlers.test.ts`, rpc `typed.test.ts`, mock `every-method.test.ts` | `deploy.contract.ts` (`mockOnly`) | — | — | — |
| 15.2 | `core/test/deploy/{script,stream,mask,stage,read,runner,pretend}.test.ts`, `core/test/util/shell-quote.test.ts` | — | — | — | `deploy-runner.integration.test.ts` |
| 15.3 | `core/test/deploy/service/*.test.ts`, store tests | `deploy.contract.ts` on both targets | — | — | `deploy.integration.test.ts` |
| 15.4 | `mock-core/test/deploy-scenario.test.ts` | — | — | — | — |
| 15.5 | component/store tests under `packages/app/src/applets/deploy/**/__tests__` | — | `deploy.spec.ts` | — | — |
| 15.6 | — | — | — | `e2e/specs/deploy.spec.ts` | — |

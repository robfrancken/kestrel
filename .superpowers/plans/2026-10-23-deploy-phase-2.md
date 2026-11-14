# `deploy` Phase 2: team deploys and server management — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Write each task's tests first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Superset task ROB-181, plan only. No code until the coordinator approves it.

**Goal:** `deploy` Phase 2 (design §2.2, §3.13, §6), so `deploy` covers team deploys and day-to-day server management:
- several Servers per environment, prepared together and switched together;
- the hand-offs: migration SQL opens in `database` (workflow 8), and a failed deploy opens for investigation (workflow 9), with the `.env` keys changed since the last good deploy (names only);
- a write-only `.env` key editor, a deploy key created on the server, and a Home section of recent deploys;
- server management through change sets: sites (nginx), PHP versions and per-site pools, TLS (certbot), services, workers (Supervisor), cron and the firewall (ufw, with a lockout guard), with drift detection on every file {applet.deploy} manages;
- the optional `upload` source.

**15.8 (the review gate) is out of this build order.** It needs `review`'s 14.12, which isn't planned yet. The contract PR carries its fields, so 15.8 is additive later (§3.10 says what it needs).

**Architecture:**
- **Contract:** one additive PR first, 2.29.0. It also carries the Phase 2 mock and the contract cases (15.16's mock half), as 15.1 carried 15.4.
- **Core, deploys:** parallel PRs in `packages/core/src/applets/deploy/**` for several Servers, `.env` and the deploy key. The runner gains two internal stages.
- **Core, server management:** a read-only probe (shared core, `packages/core/src/servers/probe.ts`), a detached job runner extracted from 15.2's runner, and a change-set engine in `packages/core/src/applets/deploy/changes/**`, with one module per area.
- **UI:** a new `servers` feature (the Server page) and additions to the `deploys` feature, both against the mock.
- **Other lanes:** `database`'s `features/sql-review/` (approved in the design's coordinator notes), `apps/desktop`'s "Run a program?" box (as #159 did), `test/env/server-lab/**`.

**Tech stack:**
- TypeScript, zod 4, Vue 3 with the `Common*` wrappers, Vitest.
- On the server: bash, GNU coreutils, util-linux, and the tools each area manages (nginx, PHP-FPM, Supervisor, cron, certbot, ufw, apt). The core sends scripts over `@suite/ssh`, as Phase 1 does.
- No new dependency. The line diff for change sets is a small LCS in `packages/core/src/util/line-diff.ts` (§2, choice 9).

**Spec:**
- `docs/superpowers/specs/2026-10-20-deploy-applet-design.md`, especially §2.2, §3.2–§3.13, §4, §5, §6, §7 and the coordinator approval at its end;
- `review`'s design §3.10 and RV8 (the release-gate seam);
- `.superpowers/plans/2026-10-20-deploy-phase-1.md` (the 15.2/15.3 seam and its choices, which still hold);
- `briefs/deploy-phase1-reviews.md` and the #163 review notes.

## Global constraints

- **Writing names:**
  - Never write the product name or an applet's display name. Code uses `@suite/brand`. Text writes `{brand}` and `{applet.deploy}`.
  - Every user-facing string goes in the owning feature's `locales/en.json`.
- **UI:**
  - `Common*` wrappers only.
  - A `data-testid` on every interactive element.
  - Phase 1's test ids stay as they are.
- **Contracts are frozen** in feature branches. Everything in §5 lands in the contract PR first.
- **Remote commands:**
  - Every value the core inserts into a remote script goes through `shellQuote` (`packages/core/src/util/shell-quote.ts`), inside a named builder (`suite/no-shell-string`).
  - Every privileged command is an argv array, run as `sudo -n -- <argv>` (or directly when the SSH user is root). Never a shell string under sudo.
  - Values that reach a server-side file go through that file format's own check, which refuses rather than escapes (§4.2).
- **Secrets:**
  - `.env` values travel only renderer → core → the server's stdin. They are never read back, never in argv, logs, events, records, change sets, the timeline or an error.
  - The deploy key's private half, and certbot's private keys, never leave the server.
  - No method takes a sudo password, and no record stores one.
- **What {applet.deploy} never does on a server:**
  - It never overwrites a file it didn't show, nor one that changed since it was shown.
  - It never applies a firewall rule set that doesn't keep this machine's SSH session reachable, and it never applies one without the timed revert.
  - It never runs the app, a worker or a cron job as root.
- **Network:** no new host for {brand} itself. Each plan and change set lists the hosts the *server* will reach.
- **Checks and e2e:**
  - Workers run only the test files they write or change, and lint only their changed files.
  - e2e specs are written, never run, in a feature branch.
  - The `server-lab` integration tests are written, and run only in the dev run (Docker is down on this machine).
- **Each PR before it opens:**
  - the `designing-solid-dry` and `reviewing-for-security` skills on the diff;
  - §4's checklist rows answered with file:line;
  - a Conventional Commits title that lists the requirement ids.

## Review focus

The six inputs most likely to bite a user that no single task's happy path exercises. Each has a test in the PR that owns it.

1. **A worker command `php artisan queue:work --queue=high #fast`, or a cron command with a `%`.** Supervisor reads ` #` as a comment and cron reads `%` as a newline, so the file would run something else. The schema refuses both, and the renderer refuses them again. Owner: PR 1, `recipe.test.ts`; PR 12, `workers.test.ts` and `cron.test.ts`.
2. **A rule set that allows SSH only from `10.0.0.0/8` while this machine reaches the server through a bastion at `192.168.4.7`.** The guard refuses it before planning. A rule set that passes the guard but still drops the next connection (a port forward, say) is reverted after 120 s, because the revert is cancelled only from a fresh SSH session. Owner: PR 13, `guard.test.ts` and `firewall-apply.test.ts`.
3. **A teammate hand-edits the nginx file between Review changes and Apply.** Apply checks each file's hash on the server before it writes, and refuses with nothing written. Owner: PR 9, `apply-script.test.ts`.
4. **The app's user swaps a worker's log file for a link to `/etc/sudoers`.** Supervisor and nginx run as root and open their logs as root, so their logs live only in root-owned folders, never under the deploy path. Owner: PR 12 and PR 10, the template tests.
5. **Three Servers, one of them slow, or a push during prepare, or the laptop closing at the barrier:**
   - no Server switches before every Server finished `beforeSwitch`;
   - different commits fail the run before approval;
   - re-attaching continues the switch.

   Owner: PR 4, `fleet.test.ts`.
6. **A `.env` value with `"`, `'`, `$`, `\`, `#` and spaces.** Laravel's phpdotenv reads back the exact string, and the value never appears in a process list or a log. Owner: PR 5, `env-write.test.ts`.

---

## 1. C4 re-check of the design against `dev` (20cca51e, 2.27.0)

### 1.1 What is already on `dev`

| Design item | On `dev` | Where |
|---|---|---|
| `ApprovalRequest.atLeast` | **yes, since 2.16.0** (the review of #147: a failed migration preview asks at `typed` at least) | `contracts/src/protection.ts:164-167`; applied in `core/src/runtime/protection.ts:209-211`; deploy passes `atLeast: plan.rung.rung` (`runs.ts:572`) |
| `RungSource` `gate` | **no** | `RUNG_SOURCES = ['default', 'personal', 'team', 'connection']` (`protection.ts:89`). `requireApproval` keeps the class's own source when `atLeast` raises the rung (`protection.ts:212`) |
| `DeployPlan.gates`, `ReleaseGateResult` | **no** | not in `applets/deploy/runs.ts`; `packages/core/src/gates/` doesn't exist; `review` defines no gate type |
| `review.approvalFor { sha }` | **no** | the catalogue payload is `{ branch }` only (`handoffs.ts:240-245`). That is `review`'s contract (14.12) |
| Several Servers | refused | target problem `severalServers` (`targets.ts:25`; `core/.../targets.ts:60`); `DeployTarget.server` and `DeployRunSummary.serverId` are single |
| `environments.<key>.site`, `workers`, `schedule`, `cron`, `servers` | **no**, but kept | `DeployEnvironmentSettingsSchema` is a `looseObject` (`recipe.ts:225`), so a file with these keys saves and reads today without validation |
| The `salt` file (§3.3) | **no** | `stage.sh` never creates it. 15.10 adds it |
| Script strategy's metadata folder | `<path>/.git/.<executableName>/` | ROB-171 (#173): `layout.ts:30-47`. §3.3 still says `<path>/.<executableName>/` for both |
| Step ids | no `upload` | `DEPLOY_STEP_ID_PATTERN` (`runs.ts:54-55`) |
| `database.openSqlReview` | provisional, `link: true`, carries raw SQL; not registered | `handoffs.ts:190-200`; nothing in `packages/app` registers it |
| `database.openConnection` | catalogue only | `handoffs.ts:215-220`. `sites`' 13.14 registers it (sites Phase 2 plan, PR 13). Until then the investigate action is hidden |
| `code.newScratchpad`, `shell.openInEditor { remoteRoot }` | registered | `code/features/workbench/composables/commands.ts`; `features/handoffs/composables/editor.ts`, `core/src/editor/open.ts` |
| Home sections | `ctx.home.section` | `shell/types.ts:303-337`. Orders: Projects 10, Databases 20, Recent activity 25, Servers 30; `sites` claims 35 (sites Phase 2 plan §3.5) |
| A server probe for workflow 12 | **no** | `sites.compareEnvironment` (13.21) isn't built. Per §3.10, deploy's probe goes to shared core |
| Detached runner | stage-specific | `runner/runner.ts` (`upload`, `launch`, `ifOurs`, `readStatus`): reusable transport, typed to `StageName` and a deploy path's run folder |
| A line diff | **no library**, and a naive one | `plan.ts:172-184` (`recipeChanged`) lists removed then added lines, in no order |
| Timeline kinds | `deploy`, `rollback` | `contracts/src/timeline.ts:11-20`. A server change has none |
| Renderer-entered secrets | precedent | the `secret` prompt answers with a value from the renderer (`prompts.ts:69`); `redact()` scrubs fields matching `SECRET_NAME_PATTERN` (`connections.ts:63`) |
| `main.confirmProgram` `deployRecipe` | `recipe { project, environment, server, repository, healthCheckUrl, commands }` | 2.17.0 (§5.r); `askOnce` caps the review at `REVIEW_LIMIT` (`programs/ask-once.ts:26`) |
| Store migrations | `013-deploy.sql`, `014-history-params.sql` | the next free numbers go to the PRs in merge order |
| `CONTRACT_VERSION` | 2.27.0; **2.28.0 is claimed** by the sites Phase 2 contract (its plan, PR 1) | so this plan's contract is 2.29.0, or the next free minor at merge |

**What the design gets wrong, or leaves open, against what's on a real server:**

1. **Worker logs under `shared/storage/logs`** (§3.13, Workers row). Supervisor runs as root and opens `stdout_logfile` as root, following links. The deploy path belongs to the app's user, so the app could swap the log for a link to `/etc/sudoers` and get root to append to it. Logs go to root-owned `/var/log/<exe>/`. nginx is the same, so its logs go to `/var/log/nginx/`.
2. **`<exe>-<project>-<env>` file names** (§3.13).
   - The Project's name comes from each teammate's folder, so two teammates would write two configs for one site.
   - Debian's cron ignores files in `/etc/cron.d` whose names contain a `.`.
   - Names use a slug of the deploy path instead, which the team shares and which is unique on a server (§3.4).
3. **"A per-site pool … running as the Server's user"** (§3.13, PHP row).
   - With a root SSH user, the pool would run as root, and PHP-FPM refuses that.
   - With a sudo user, a bug in the app becomes root.
   - The app's user is the deploy path's owner instead, and never root. A warning shows when that user has passwordless sudo (§3.4, Q1).
4. **"MySQL 8.4 … from Ubuntu"** (§3.13, Services row). Ubuntu 24.04's archive ships MySQL 8.0. 8.4 needs Oracle's apt repository. The archive's own version is the default (Q3).
5. **Worker and cron command lines run on the server**, as recipe lines do, but the design gives them no "Run a program?" approval. A renderer that saves the project file could otherwise start any command under Supervisor. They join the recipe's approval (§3.4, Q9).
6. **The upload source has no WP.** §6's 15.7 lists its contract, but no Phase 2 WP builds it. PR 18 builds it, last (Q7).
7. **"Adopt existing checkout"** (§3.3) has no WP either. It moves to Phase 3, beside provisioning's adoption of a hand-built server (Q8).
8. **The git host's first host-key trust on the server** (manual check DEPLOY-3). A new deploy key fails at the first fetch until someone runs `ssh git@github.com` on the server. The deploy-key panel adds an explicit trust step (§3.6, Q5).

### 1.2 Edits the coordinator applies to the spec files

Section numbers are the deploy design's unless named otherwise.

1. **§2.2:** add the requirement table:

   | Id | Requirement |
   |---|---|
   | DEPLOY-15 | Several Servers per environment: prepared together, one plan, no switch before every Server finished `beforeSwitch`, and **Roll back all**. |
   | DEPLOY-16 | Migration SQL opens in {applet.database} as a read-only review (workflow 8). |
   | DEPLOY-17 | A failed deploy offers its investigate actions, and names the `.env` keys changed since the last good deploy, never their values (workflow 9). |
   | DEPLOY-18 | A write-only `.env` key editor: key names listed, values never read back. |
   | DEPLOY-19 | A deploy key created on the server. Only its public half leaves the server, and the git host is trusted explicitly. |
   | DEPLOY-20 | Home lists recent deploys across Projects. |
   | DEPLOY-21 | The Server page shows a read-only probe: OS, uptime, load, memory, disk, PHP versions, services and privilege. |
   | DEPLOY-22 | Every server change is a change set shown exactly (file diffs, argv commands, packages). Approval covers its hash. Validation runs before any reload, and a failure restores the files. |
   | DEPLOY-23 | Every managed file carries a header with its body's hash. Drift (hand-edited, out of date, missing, foreign) is shown, and never overwritten unseen. |
   | DEPLOY-24 | Sites (nginx) with per-site PHP-FPM pools, and PHP versions side by side. |
   | DEPLOY-25 | TLS through certbot on the server. The private key never leaves it. |
   | DEPLOY-26 | Services (MySQL or MariaDB, PostgreSQL, Redis): install, start, stop, restart, remove. |
   | DEPLOY-27 | Workers (Supervisor) and cron (the scheduler and custom jobs). |
   | DEPLOY-28 | The firewall (ufw), with the lockout guard and the timed revert. |
   | DEPLOY-29 | The optional `upload` source. |
   | DEPLOY-30 | The review gate (15.8, after `review`'s 14.12). |

2. **§3.3 layout:**
   - "`.<executableName>/`" applies to `releases`. For `script` it is `<path>/.git/.<executableName>/` (ROB-171, #173).
   - Add `deploy_key` and `deploy_key.pub` (§3.12), and `env/<releaseId>.keys` (one `KEY<TAB>sha256` line per key, written when a release goes live).
   - `salt`: "created by the first snapshot after 15.10 merges".
   - Replace "Phase 2 adds an **Adopt existing checkout** change set" with "Adopting an existing checkout moves to Phase 3 (§2.3)".
3. **§3.6 review gate:** replace the `atLeast` sentence with "`ApprovalRequest.atLeast` exists since 2.16.0 (a failed migration preview). 15.7 adds `atLeastFrom: 'gate'`, which makes `requireApproval` report the source `gate` when the gate is what raised the rung, and `RungSource` `gate`. `ReleaseGateResult` lives in `packages/contracts/src/gates.ts`. An unmet `required` gate needs `deploy.approve`'s `overrideReason`, recorded in `data.gates`."
4. **§3.7, "Several Servers":** replace the bullet with this plan's §3.7.
5. **§3.8:** add "Phase 2 adds the methods, types and events of the deploy Phase 2 plan's §5 (2.29.0)."
6. **§3.10:**
   - `database.openSqlReview` is final and **not a link**: it carries SQL, and a link must never put SQL on screen under "This SQL runs on deploy". The link form is `deploy.previewMigrations { deployId }`.
   - Add `deploy.openServer { serverId, jobId? }` (link).
   - `database.openConnection` is registered by `sites`' 13.14, and is hidden until then.
7. **§3.12:**
   - Changed keys are compared with SHA-256 of `salt ‖ NUL ‖ value`, computed on the server with coreutils' `sha256sum`, not an HMAC (it needs no `openssl`; the hashes never leave the server).
   - The editor writes single-line values only.
   - The deploy key is `<meta>/deploy_key`. The git host is trusted with `deploy.repoKey.trustHost`, which compares fingerprints the user saw.
8. **§3.13:**
   - Managed file names are `<exe>-<slug>`, where the slug comes from the deploy path (`/var/www/shop` → `var-www-shop`).
   - The app's user is the deploy path's owner, and never root.
   - Supervisor logs go to `/var/log/<exe>/<slug>-<name>.log`, and nginx's to `/var/log/nginx/<exe>-<slug>.{access,error}.log`.
   - MySQL comes from Ubuntu's archive (8.0 on 24.04).
   - Cron schedules are five numeric fields.
   - Add this plan's §3.1 (change sets), §3.2 (header and drift) and §3.3 (privilege).
   - The probe lives in `packages/core/src/servers/probe.ts`.
   - Worker and cron commands join the recipe's approval.
9. **§3.13 table, Workers row:** strike "log under `shared/storage/logs`". **Sites row:** add "an ACME location served from `/var/lib/<exe>/acme`, so a switch never breaks a renewal".
10. **§4.1 and §4.3:**
    - The Server page's tabs are Overview, Sites, PHP, Services, Workers, Cron, Firewall and Activity.
    - Home's **Recent deploys** has order 40.
    - Test ids as in this plan's PRs 7 and 14–16.
11. **§5:** `server-lab` also has git, curl and Composer, so the several-Servers integration test deploys to `php-app` and `server-lab` together.
12. **§6 Phase 2 table:**
    - 15.16's mock and contract cases fold into 15.7.
    - 15.9–15.15 are split into this plan's PRs with their lanes.
    - The upload source is PR 18.
13. **§7:** add D15–D19 from this plan's §6 answers (Q1, Q2, Q5, Q8, Q9).
14. **02-contracts §5:** a §5.af note for 2.29.0. The coordinator writes it once the contract PR is open (§5.ae is the sites Phase 2 contract's).

## 2. Builder's choices (where the design left a choice, or the code already answers)

1. **The contract PR carries the mock and the contract cases** (15.16's mock half). Each case for a core that isn't built yet is `mockOnly: '<PR>'`, and the core PR that builds it drops the tag.
2. **Change sets don't go through main's "Run a program?" box.** Their root commands are fixed argv the core builds from templates, and every inserted value is checked. The command lines a user writes (workers, cron, the scheduler) are covered by the recipe's approval (choice 3). The safety ladder walks each change set as the design's table says.
3. **Worker, scheduler and cron lines join the recipe approval.**
   - Main's box gains `recipe.processes`, listed under "Keeps running" and "On a schedule".
   - The approval key covers them, so a changed worker command asks again.
   - Applying a workers or cron change set refuses with `recipeNotApproved` until the recipe is approved.
   - Every environment asks once more after PR 12 merges.
4. **Privileged work is one `sudo -n -- <argv>` per command** (or no `sudo` when the SSH user is root), never `sudo bash <script>`.
   - What runs as root is exactly the argv the change set shows.
   - Files are staged in the job's run folder and installed with `sudo -n -- install -o -g -m`.
5. **One server lock for change sets:** `/run/lock/<exe>-server/`, made with `sudo -n mkdir` (atomic). It holds `owner.json` (`{ jobId, by, since, pid }`), is root-owned, and is cleared at reboot. Two machines, or two SSH users, never change one server at once.
6. **Job run folders** are `<home>/.<exe>/jobs/<jobId>/` (mode 700) in the SSH user's home. The probe reports `$HOME`, and the change set stores it, so the core builds absolute paths for re-attach.
7. **The detached runner is extracted, not copied.** `runner/detached.ts` takes `{ runDir, name, script }` and does upload, launch, follow, cancel and attach. 15.2's `runner.ts` calls it, with no behaviour change, and its goldens stay. Jobs call it too.
8. **Jobs are their own records,** not `DeployRun`s: `ServerJob` (§5.6), table `server_jobs`, and events `deploy.job.*`. A deploy run is tied to a Project environment, and a firewall change isn't. A job tied to a Project environment also writes a timeline entry, of the new kind `serverChange`.
9. **A line diff in `packages/core/src/util/line-diff.ts`:** an LCS over lines, giving a unified diff with three lines of context. Above 5,000 lines on either side, it shows the whole file as replaced. `plan.ts`'s `recipeChanged` uses it too (its diff today loses the order).
10. **The probe is shared core** (`packages/core/src/servers/probe.ts`), as §3.10 asks when deploy's probe lands before workflow 12. It is read-only, needs no sudo, and adds what needs sudo (ufw status, certificates) only when the user has root or passwordless sudo.
11. **Change sets for a site, TLS, workers or cron name a Project environment** and one of its linked Servers. The Server page lists the environments linked to that Server. With several Servers, the user applies on each.
12. **Keep live** is a change set that rewrites only a hand-edited file's header, so the live body becomes the recorded one. It never changes the body.
13. **Rendering re-checks every value against its file format** (§4.2), even though the contract's schemas checked them. A project file edited by hand reaches the renderer through the same zod parse, but the renderer doesn't trust that.
14. **A second deploy leg's SHA must match** (§3.7): every Server prepares the environment's branch, and the run fails before approval if they resolved different commits.
15. **`deploy.inspect`, `deploy.releases.list`, `deploy.lock.break` and `deploy.runs.log` take an optional `serverId`.** It defaults to the migrate Server, which is the only Server in a one-Server environment.
16. **The Home section** (`deploys`, order 40) reads `deploy.runs.recent` and follows `deploy.run.changed`.
17. **A small `UnifiedDiff.vue` in the `servers` feature** renders the core's diff text as text nodes, never HTML. If jscpd flags it against `database`'s `schema-diff/DdlDiff.vue`, both move to `packages/app/src/shared/components/` in a follow-up, outside these lanes.

## 3. Design

### 3.1 Change sets (15.11, DEPLOY-22)

**Plan:** `deploy.changes.plan({ serverId, request })` → `ServerChangeSet` (§5.6). It is built in this order:

1. **Read the server.** One read-only script reports the probe, the app user (`stat -c %U <path>`), each target file's content and its SHA-256 (at most 256 KiB each; nothing under `/etc/letsencrypt` but the renewal hook), and what the area needs: `nginx -v`, `php-fpm<v> -v`, `supervisorctl version`, `ufw status verbose` and `$SSH_CONNECTION`.
2. **Render.** The area module renders each file from the project file's settings (or the request's own values, for server-level areas) and its template.
3. **Diff.** Each file gets a `file` operation with `before` (the live text, or null when it's new), `after` (null when removed), `beforeHash`, a unified diff and its drift (§3.2).
4. **Add commands** as argv, each with `sudo` and `why`: validators, `ln -sfn` for `sites-enabled`, reloads, `apt-get`, `certbot`, `ufw`, `systemctl`.
5. **Add packages:** install and remove lists, and the sources (`ppa:ondrej/php`).
6. **Hash.** `hash` is SHA-256 of canonical JSON over `{ applet: 'deploy', serverId, request, operations (every field), riskClass, createdAt }`.
7. **Register the preview** with `registerPreview` (riskClass, target `<server name>`, the hash and a facts-only summary).

The change set lives in core memory for 15 minutes (`PREVIEW_TTL_MS`).

**Apply:** `deploy.changes.apply({ changeSetId, hash })`.
- A stale hash is `PREVIEW_REQUIRED` `mismatch`, and an expired change set is `expired`.
- It calls `requireApproval({ applet: 'deploy', riskClass, target: <server name>, context, previewHash: hash, summary, link: deploy.openServer })`. The context is the Project environment when the request names one, else the Server's own tag (`{ tag: server.environment, name: server.name }`).
- Then it builds the job script, starts it through `runner/detached.ts` and answers `{ jobId }`.

**The job script** (`changes/script.ts` builds it; `changes/apply.sh` is its static library, bundled with `?raw` like `stage.sh`). Its steps, each a `ServerJobStep` with streamed output:

| Step | Does | On failure |
|---|---|---|
| `lock` | `sudo -n mkdir /run/lock/<exe>-server`, then `owner.json`. A lock whose pid is gone is stale and taken over | `serverLocked`, nothing touched |
| `verify` | Each file's live SHA-256 equals the change set's `beforeHash` (or the file is absent when `before` was null) | `changedSincePlan`, nothing touched |
| `packages` | `apt-get update`, then `install` or `remove` (`DEBIAN_FRONTEND=noninteractive`, `-y`, `--no-install-recommends`), adding the PPA first when listed | fail. Packages already installed stay, as the plan says |
| `files` | Back up each existing file (`sudo -n cp -a --`) into `<run>/backup/<n>`, then `sudo -n install -o <owner> -g <group> -m <mode> -- <run>/files/<n> <path>`, or `sudo -n rm -f --` | restore every backup, remove every new file |
| `validate` | The area's validators (`nginx -t`, `php-fpm<v> -t`, `supervisorctl avail`) | restore, then validate again; the job ends `reverted` |
| `commands` | The change set's other commands, in order (`ln -sfn`, `systemctl enable`, `certbot`, `ufw`) | restore, validate; `reverted` |
| `reload` | `systemctl reload nginx`, `systemctl reload php<v>-fpm`, `supervisorctl update` | restore, validate, reload again; `reverted` |
| `guard` | Firewall only (§3.5) | the timed revert fires |
| `unlock` | Removes the lock if it's ours. Always runs, from the `EXIT` trap | — |

- The script runs under `set -Eeuo pipefail`, with a watchdog of 30 minutes per job (`apt-get` can be slow) and a `TERM` trap that does `revert` then `unlock`.
- **Cancel** is allowed at any time. Before `files` it changes nothing. After `files`, the trap restores the backups and reloads, and the job ends `cancelled` with `reverted: true`.
- Packages are never uninstalled by a revert. The plan's warning `packagesStay` says so.
- Output is redacted by the core and capped like deploy output. No `.env` value goes through a job.

**Re-attach:** like deploy runs. A job whose core restarted is `detached`, and `deploy.jobs.get` re-attaches it through `runner/detached.ts`.

### 3.2 Managed files and drift (15.11, DEPLOY-23, D9)

**Header:** the first line of every managed file. It uses `#` for nginx, cron and shell files, and `;` for the PHP-FPM pool and Supervisor ini.

```
# <exe>-managed v1 sha256:<64 hex> · {brand} {applet.deploy} · <Project name> · <environment key> · do not edit: edits show as drift
```

- `<exe>` is `brand.executableName`, fixed at the first public release (D13). The parser matches only `^[#;] <exe>-managed v1 sha256:([0-9a-f]{64})`. The rest of the line is for people. The brand's display name is read at render time, so a rename changes no hash.
- The **body** is everything after the header line. The hash is SHA-256 of the body's UTF-8 bytes.

**Drift states** (`ManagedFile.drift`):

| State | When | The Server page shows |
|---|---|---|
| `none` | The header's hash equals the live body's, and the body equals the rendered one | Nothing |
| `handEdited` | The header's hash ≠ the live body's hash | "Edited on the server", with the diff from the last recorded body (when the change set's `before` has it) and **Apply** (overwrite, the diff shown) or **Keep live** (re-stamp the header, choice 12) |
| `outOfDate` | The header matches, but the rendered body differs: the project file changed | "Differs from the project file", with **Review changes** |
| `missing` | Expected from the project file, absent on the server | **Review changes** (create) |
| `foreign` | A file at a managed path with no header (someone else wrote it) | Shown, never overwritten without the diff and the warning `foreignFile` |

- Server-level drift (`handEdited`) needs no Project: `deploy.servers.state` reads every file whose path matches a managed pattern and checks its header.
- `outOfDate` and `missing` need the desired state. For each Project environment linked to this Server (`store.projectLinks.forTarget('shared', 'server', id)`), the core reads its project file and renders it.
- **"Never overwrite a hand edit without showing it"** has two parts. The plan's `before` is the live text, so the diff shows exactly what is replaced. Apply's `verify` step refuses when the live file changed since the plan.

### 3.3 Privilege: `sudo -n` (15.11, D8)

- The probe reports `privilege`: `root` (uid 0), `sudo` (`sudo -n true` exits 0), `sudoPassword` (sudo exists, but `sudo -n` says a password is required) or `none`.
- Every change-set method refuses `sudoRequired` (`sudoPassword` or `none`) before planning. The hint names the line to add, `<user> ALL=(ALL) NOPASSWD: ALL`, and says {brand} never asks for a sudo password.
- No contract field, prompt or record carries a sudo password. A test asserts that no `deploy.*` method's params schema has a key matching `SECRET_NAME_PATTERN`, except `deploy.env.set`'s `secret`.
- **The app's user** (pool, workers, cron) is the owner of the environment's deploy path, read on the server. It is refused (`appUserRoot`) when that owner is root. When that user is the SSH user and has passwordless sudo, the change set warns `appUserSudo` ("a bug in the app can run commands as root"), and the docs recommend a separate deploy user (Q1).
- Every user and group name inserted into a file matches `^[a-z_][a-z0-9_-]{0,31}$`.

### 3.4 The areas (15.12, 15.13)

**Names:**
- `slug(path)`: the path's segments joined with `-`, with `.` turned into `_` (`/var/www/shop` → `var-www-shop`).
- Above 60 characters, the slug is its first 51 characters, `-`, and the first 8 hex characters of SHA-256(path).
- Every managed name is `<exe>-<slug>` plus a suffix. The header names the Project and environment for people.

| Area | Files (owner root, mode 0644 unless said) | Commands | Class |
|---|---|---|---|
| **Site** (apply) | `/etc/nginx/sites-available/<exe>-<slug>.conf`:<br>• `server_name` = the domains; `root <path>/current/public`;<br>• `fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name`;<br>• the pool's socket; `client_max_body_size`;<br>• `location ^~ /.well-known/acme-challenge/ { root /var/lib/<exe>/acme; }`;<br>• logs in `/var/log/nginx/<exe>-<slug>.*.log`;<br>• the TLS block when a certificate exists and `tls` is `letsencrypt`.<br>`/etc/php/<v>/fpm/pool.d/<exe>-<slug>.conf`: `user`/`group` = the app user; `listen = /run/php/<exe>-<slug>.sock`, owned by `www-data`, mode 0660; fixed `pm` defaults. No `slowlog` or `error_log`, which the root master would open | `install -d /var/lib/<exe>/acme`; `ln -sfn` into `sites-enabled`; validate `nginx -t` and `php-fpm<v> -t`; reload `php<v>-fpm`, then nginx | `write` |
| **Site** (remove) | both files removed | `rm` the `sites-enabled` link; validate; reload | `destructive` |
| **PHP** (install) | — | packages `php<v>-fpm` and `php<v>-{cli,mbstring,xml,curl,zip,mysql,pgsql,sqlite3,bcmath,intl,gd,redis}`; source `ppa:ondrej/php` (D10); `systemctl enable --now php<v>-fpm` | `provision` |
| **PHP** (remove) | — | packages removed. Refused (`phpInUse`) while a managed pool uses that version | `destructive` |
| **PHP** (CLI default) | — | `update-alternatives --set php /usr/bin/php<v>` | `write` |
| **TLS** (issue) | the site file re-rendered with its TLS block; `/etc/letsencrypt/renewal-hooks/deploy/<exe>-reload-nginx` (0755: `systemctl reload nginx`) | first `certbot certonly --webroot -w /var/lib/<exe>/acme --cert-name <exe>-<slug> -d <each domain> --non-interactive --agree-tos` with `--email <e>` or `--register-unsafely-without-email` (Q6); then validate and reload | `write` |
| **TLS** (remove) | the site file without its TLS block | `certbot delete --cert-name <exe>-<slug> --non-interactive`; validate; reload | `write` |
| **Service** | — | install: packages from Ubuntu's archive (`mysql-server`, `mariadb-server`, `postgresql`, `redis-server`), bound to localhost by their Ubuntu defaults, with root through socket auth and no password generated. Start, stop and restart through `systemctl`. Remove: `apt-get remove`, which keeps the data (warning `dataStays`) | install `provision`; start, stop, restart `execute`; remove `destructive` |
| **Workers** (apply) | `/etc/supervisor/conf.d/<exe>-<slug>-<name>.conf`:<br>• `[program:<exe>-<slug>-<name>]`; `command=/bin/bash -lc <shellQuote(cmd)>`;<br>• `directory=<path>/current`; `user=<app user>`; `numprocs`;<br>• `process_name=%(program_name)s_%(process_num)02d`;<br>• `autostart`, `autorestart`, `stopasgroup` and `killasgroup` true; `stopwaitsecs=3600`;<br>• `environment=PATH="<meta>/bin:/usr/local/bin:/usr/bin:/bin"` when `recipe.php` is set;<br>• `stdout_logfile=/var/log/<exe>/<slug>-<name>.log` with `redirect_stderr=true`.<br>Workers no longer listed are removed | `install -d -m 0755 /var/log/<exe>`; validate `supervisorctl avail`; reload `supervisorctl update` | `write` (remove `destructive`) |
| **Workers** (restart) | — | `supervisorctl restart <exe>-<slug>-<name>:*` for each worker | `execute` |
| **Cron** | `/etc/cron.d/<exe>-<slug>`:<br>• `SHELL=/bin/bash` and `PATH=…` lines;<br>• `* * * * * <user> cd <path>/current && php artisan schedule:run >/dev/null 2>&1` when `schedule`;<br>• `<schedule> <user> cd <path>/current && <command>` for each job.<br>Removed when nothing is left | none: cron re-reads `/etc/cron.d` | `write` |

- **The design's "a switch needs no FPM reload"** holds: `$realpath_root` resolves `current` on each request.
- **TLS's pre-check** runs on the server. It compares `getent ahosts <domain>` with `hostname -I`, and warns `dnsNotHere` (a cloud server's public address is often not on its interface, so this is a warning, not a refusal) and `acmeNeedsPort80`. {brand} reaches no ACME server and reads no private key. `deploy.servers.state` lists certificates from `certbot certificates` (names, domains, expiry) only.

### 3.5 The firewall and its lockout guard (15.14, DEPLOY-28)

**Rules:** `FirewallRule { action: 'allow' | 'deny' | 'limit', port, toPort, proto: 'tcp' | 'udp' | 'any', from: 'any' | CIDR, comment }` (§5.6).
- `deploy.servers.state` reads them from `ufw status numbered` (sudo).
- A request carries the whole desired list in order. The plan diffs it against the live list and emits `ufw delete <n>` (from the highest number down) and `ufw insert <n> …` or `ufw allow …` argv, then `ufw --force enable` when enabling.

**The guard, in the core, before any plan exists** (`changes/guard.ts`, pure):
1. The plan's read takes `$SSH_CONNECTION` from the server: the client address the server sees (this machine, or the last jump host) and the port sshd answered on.
2. The guard walks the desired rules in ufw's order, first match wins, with ufw's default incoming policy `deny`.
3. It requires that tcp to that port from that address is allowed (`allow` or `limit`). IPv4 and IPv6 CIDRs are matched with the same `node:net` `BlockList` the egress package uses.
4. Otherwise it refuses `firewallLockout`, naming the address and the port.
5. It also warns `sshRestricted` when the SSH rule allows only some sources: teammates elsewhere may lose access.

**Apply, on the server** (`changes/areas/firewall.ts`; the script parts are in `apply.sh`):
1. Before any `ufw` change, the script saves `/etc/ufw/user.rules`, `user6.rules` and whether ufw is active into the run folder.
2. It arms the revert: `sudo -n setsid nohup bash -c '<restore script>'`. The restore script sleeps 120 s, restores both files, then runs `ufw reload`, or `ufw disable` when ufw was inactive. Its pid goes to `<run>/revert.pid`, and an event `guard { armed: true, deadline }` is emitted.
3. It applies the `ufw` commands and ends `ok`. The job then shows `guard: waiting`.
4. **The core proves reachability from a fresh connection.** It opens a new session through `servers.open` (new TCP connections all the way through the jump hosts; an established session would survive the change through conntrack). It retries every 5 s until 10 s before the deadline.
5. Only over that fresh session does it run `sudo -n kill <pid>`. Before that, it checks that `ps -o args= -p <pid>` is the revert script (the runner's `ifOurs` pattern).
6. Then the job ends `succeeded`.
7. If no fresh session succeeds, the revert fires. The core checks again after the deadline (fresh session, rules restored) and ends the job `reverted`, with the error `firewallReverted`.
8. If the core dies, the revert fires. That is the safe default.

**It can't be skipped:**
- No method or request field turns the guard or the revert off.
- The guard runs in `plan`, and again in `apply` against a fresh `$SSH_CONNECTION` read.
- The script builder puts the arm step before the first `ufw` argv. `firewall-script.test.ts` checks that order.
- The core's cancel of the revert is sent only over a session it opened after the apply. `firewall-apply.test.ts` asserts it on the fake backend: the `kill` comes from the second `open()`, never the first.

### 3.6 `.env` and the deploy key (15.10, 15.15, DEPLOY-17 to DEPLOY-19)

**The `.env` file:** `<path>/shared/.env` (`releases`) or `<path>/.env` (`script`), as the masking filter already chooses.

**The key editor:**
- **`deploy.env.keys`** runs a read-only awk parser on the server, the same rules as `mask.awk` (`export`, quotes, `=` in values). It prints each key's name and whether its value is empty. Values never leave the awk process.
- **`deploy.env.set { changes: [{ name, secret }] }`:**
  - The `write` rung, with context the environment. The summary names the keys only: "Set APP_KEY, MAIL_PASSWORD; remove OLD_KEY · web-1:/var/www/shop/shared/.env".
  - The preview hash is SHA-256 over the names and each value's own SHA-256. It never leaves core memory.
  - Then the core spawns the write script and sends `name\0value\0…` records on stdin.
  - The script (bash; `read -r -d ''`, no argv) rewrites the file line by line: it replaces a key's line, appends a new key, or drops a removed one. Comments and other lines stay. It writes `.env.<random>` in the same folder with the original's mode (0600 for a new file), then `mv -f`s it into place.
  - Values are written single-quoted unless they contain `'`. Then they are double-quoted with `\` and `"` escaped.
  - Values with a newline, a NUL, or both `'` and `${` are refused (`unsupportedEnvValue`), so phpdotenv reads back the exact string.
  - The fields are named `secret`, so `redact()` scrubs them anywhere they're logged by mistake.
  - The method answers nothing, and its error messages never include a value.
- **Changed since the last good deploy** (`deploy.env.changedSince { deployId }`):
  - When a release goes live (the end of `activate`, `switch` or `script`), the stage writes `<meta>/env/<releaseId>.keys` (mode 600): one line per key, `KEY<TAB>sha256(salt ‖ NUL ‖ value)`, computed in bash with `sha256sum`.
  - `<meta>/salt` is 32 random bytes as hex, made on first use with `head -c 32 /dev/urandom`.
  - The method hashes the live file the same way on the server and compares it with the snapshot of the release that was live before the run (`previousReleaseId`). It returns only the names: `added`, `removed` and `changed`.
  - `baseline: null` when there is no snapshot: a release from before 15.10, or a first deploy.

**The deploy key:**
- **`deploy.repoKey.create`** (`write` rung) runs `umask 077; ssh-keygen -q -t ed25519 -N '' -C '<exe> deploy key <server>:<path>' -f <meta>/deploy_key`. The comment is limited to `[A-Za-z0-9._@:/ -]`. It refuses `repoKeyExists`, and answers the public key and its SHA256 fingerprint (`ssh-keygen -lf <meta>/deploy_key.pub`). No script ever reads `deploy_key` itself. `repo-key.test.ts` greps the builder's output to check it.
- **Use:**
  - `stage.sh`'s `fetch` and the `repository` check export `GIT_SSH_COMMAND="ssh -i <quoted key> -o IdentitiesOnly=yes -o BatchMode=yes"` when the key exists.
  - For the `script` strategy, which fetches through its own lines, `create` also runs `git -C <path> config core.sshCommand …`. The answer says so.
- **Trusting the git host** (Q5): `deploy.repoKey.get` also returns `host { name, port, known, fingerprints }`.
  - `known` comes from `ssh-keygen -F <host>` on the server.
  - The fingerprints come from `ssh-keyscan -T 10 -p <port> -t ed25519,ecdsa,rsa <host>` piped into `ssh-keygen -lf -`.
  - `deploy.repoKey.trustHost { fingerprint }` (`write` rung) scans again, and appends to `~/.ssh/known_hosts` only the key whose fingerprint equals the one the user confirmed. A host whose key changed between the two scans is refused (`hostKeyChanged`).
  - The panel shows the fingerprints beside a note to compare them with the git host's published ones.
- **Several Servers:** every `deploy.env.*` and `deploy.repoKey.*` method takes an optional `serverId`. The UI shows one row per Server.

### 3.7 Several Servers per environment (15.9, DEPLOY-15)

**Which Servers:** every `shared/server` link of the environment.
- `environments.<key>.servers` is optional: `[{ host, migrate? }]`. Hosts are compared case-insensitively with `Server.host`, because ids can't be committed.
- With the list, every listed host needs a linked Server (`serverMissing`), and every linked Server needs a listed host (`serverNotListed`). A teammate who linked only two of three Servers can't deploy a mixed fleet.
- `migrate: true` marks the migrate Server (at most one, which the schema checks). It defaults to the first Server in name order.
- `severalServers` stays in the enum, and is no longer reported.

**Stages:** the runner gains two internal stage names. The contract's `DeployStage` doesn't change: their steps report `activate`.
- `preswitch`: `migrate` (on the migrate Server only), then `beforeSwitch:<n>`.
- `switch`: `switch`, `afterSwitch:<n>`, `health`, `prune`, `unlock`, the release metadata, the `.env` snapshot and the history line.
- A one-Server run keeps `activate`, unchanged.
- `StageInput.migrate: boolean` gates `pretend` (prepare) and `migrate` (preswitch).

**The run:**
1. **Prepare on every Server in parallel**, each with its own lock and the environment's branch. One Server failing cancels the others' prepare and cleans up all of them. The run ends `failed`, and nothing live changed.
2. **One plan** once every prepare is `ok`:
   - The SHAs must agree. If they don't (a push during prepare), the run ends `failed` with a message naming both commits, after `cleanup` on every Server.
   - Commits and migrations come from the migrate Server.
   - `DeployPlan.servers` lists each Server's release and previous release.
   - The hash covers every Server's `{ serverId, path, releaseId, preswitch text, switch text }`.
3. **One approval.**
4. **`preswitch` on every Server in parallel.** The migrate Server runs `migrate` before its `beforeSwitch`. The core uploads every `switch` script while these run.
   - If a Server fails here, the core stops the others' `preswitch` and cleans up every Server. No Server switched. The run ends `failed`, and warns `migrationsNotUndone` when `migrate` ran.
5. **The barrier.** The core starts every `switch` stage once **every** `preswitch` ended `ok`.
   - "Together" means every launch is sent in parallel, within one round trip of each other, and none before the barrier.
   - A slow Server holds the others in their prepared, not-yet-live state, up to its stage timeout (§3.4's server-side watchdog). The run shows "Waiting for web-2 to finish before switch".
6. **After the switch.** One Server failing (its health check switched it back, or a step failed) leaves the others live. The run ends `failed` with `partial: true`, and the UI offers **Roll back all**.

**Roll back all:** `deploy.rollback { undoDeployId }` switches each Server back to its `previousReleaseId` from that run, as one run with one approval, on every Server in parallel. It is the same rollback stage per Server. **Roll back to this** on a Releases group (several Servers) uses `toDeployId`, each Server's release from that deploy.

**Re-attach:**
- `servers_json` stores each leg's stage and offset. `deploy.runs.get` re-attaches every leg.
- A run detached at the barrier (every `preswitch` `ok`, no `switch` started) continues the switch on re-attach. The approval covered it, and stopping half-way after `beforeSwitch` (which may have put the app in maintenance mode) is worse.
- The user can still Cancel, which cleans up every leg.

**Locks:** each Server's own path lock, as in Phase 1. Every Server's lock is taken before any leg goes on. A `locked` leg fails the start, and the core cleans up the legs it started.

### 3.8 Hand-offs (15.10, DEPLOY-16, DEPLOY-17)

- **The plan panel's migrations** gain **Open in {applet.database}**. It runs `database.openSqlReview` with the envelope `{ projectId, environmentKey, targetId: <the environment's linked connection>, payload: { sql, flags } }`, built from the plan's statements: each joined with `;\n`, and flags as `{ statement, reason }`. It is hidden when the command isn't registered or the environment has no linked connection.
- **`database`'s side** (PR 6, its own feature folder `features/sql-review/`): a read-only SQL tab.
  - The banner says "This SQL runs on deploy, not here".
  - Flagged statements are marked.
  - It has no Run button, but has **Copy** and **Open as a query** (a new query tab with the text, unsaved, with nothing run).
  - It is not a link target (§1.2 edit 6).
- **A failed run** shows an **Investigate** row:
  - **Open database** (`database.openConnection`, hidden until `sites`' 13.14 registers it);
  - **New scratchpad** (`code.newScratchpad {}` with the environment);
  - stack frames in the failed tail (`/<path>/releases/<id>/app/…php:42` and `…php line 42`) as links running `shell.openInEditor { path, line, remoteRoot: <release path> }`;
  - **`.env` keys changed since the last good deploy** (`deploy.env.changedSince`): names only, or "No snapshot to compare with".
- **`deploy.openFailedDeploy { deployId }`** opens the run there. **`deploy.openServer { serverId, jobId? }`** opens the Server page, at a job when given. Job notifications ("Changes to web-1 applied", "… failed", "… were reverted") link to it.

### 3.9 Home "Recent deploys" (15.15, DEPLOY-20)

- The `deploys` feature adds the section `deploys` (order 40, after `sites`' 35). It shows the five newest runs across Projects from `deploy.runs.recent { limit: 5 }`: the environment pill, Project · environment, `branch@sha`, the state pill and age.
- Each row runs `deploy.openDeploy`. The section's link "All deploys" opens the applet.
- The section is hidden when there are no runs. It refetches on `deploy.run.changed`, throttled to once a second.

### 3.10 What 15.8 (the review gate) will need

15.7 fixes every shape, so 15.8 is additive:
- `packages/contracts/src/gates.ts`: `ReleaseGateRequest` and `ReleaseGateResult`, with `mode` and `state` as `review`'s §3.10 has them. `data` is at most 4 KiB, with no secret-looking key.
- `DeployPlan.gates` (default `[]`), the warning `gateNotMet`, and `DeployTimelineData.gates?` (`{ gate, mode, state, overridden, reason }`).
- `deploy.approve`'s `overrideReason?` (1–500 characters, no control characters), and the refusal reason `overrideReasonRequired`.
- `RungSource` `gate`, and `ApprovalRequest.atLeastFrom?: 'gate'`.

**What 15.8 itself builds, after `review`'s 14.12:**
1. `review`'s registry, `packages/core/src/gates/`, and its provider. That is 14.12's lane.
2. `review.approvalFor` accepting `{ sha }`, a change to `review`'s contract in 14.12's contract PR.
3. `protection.ts` reporting `source: 'gate'` when `atLeastFrom` is what raised the rung. The coordinator's note already lets 15.8 touch it.
4. The shared confirm dialog wording the `gate` source (`features/safety` locale). That is a lane amendment for 15.8.
5. Deploy's side:
   - the plan calls `releaseGates.check`, and `deploy.approve` calls it again just before `requireApproval`;
   - the plan panel shows gate rows with **Open in {applet.review}**, and an override-reason field when a `required` gate is unmet;
   - the timeline records `data.gates`.

## 4. Security

### 4.1 The checklist, per PR

Rows are `reviewing-for-security`'s. "—" means the row's trigger isn't in the PR.

| PR | 1 IPC | 2 Window | 3 URL | 4 HTML | 5 SQL | 6 Shell/SSH | 7 Paths | 8 Untrusted input | 9 Secrets | 10 Deps |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 Contract | main's box gains fields: `confirmProgram` stays an `onInvoke` channel, re-validated in main | — | — | — | — | — | schemas: deploy paths, managed paths | every new schema strict where it carries commands or names; the env editor's `secret` field | no sudo password field (test); the env value is `secret`-named | — |
| 2 Runner stages | — | — | — | — | — | the new stages through `buildStageScript`; every value `shellQuote`d; goldens | — | — | — | — |
| 3 Targets for several Servers | — | — | — | — | — | — | — | `servers` hosts compared case-insensitively, never used in a command | — | — |
| 4 Coordinated switch | — | — | — | — | — | the existing runner only | — | the SHAs from `release` events, checked as SHA | — | — |
| 5 `.env`, deploy key | — | — | — | — | — | values over stdin as NUL records, never argv; the key path quoted inside `GIT_SSH_COMMAND` | the `.env` path from the strategy, never from input | `ssh-keyscan` output parsed as fingerprints only | values never logged or returned; private key never read; errors name keys only | — |
| 6 SQL review | — | — | — | text nodes only | display only, never run; **Open as a query** opens unsaved | — | — | flags are indexes, bounds-checked | — | — |
| 7 Hand-off UI | — | — | — | — | — | — | stack-frame paths mapped only under the release root | failed-tail frames matched by a strict regex | changed keys are names | — |
| 8 Probe, jobs | — | — | — | — | — | read script with assignments only; `ifOurs` before every signal; sudo argv | job run folder from validated `$HOME` | probe output framed by a random marker, every field length-capped | output redacted, never logged | — |
| 9 Change-set engine | — | — | — | — | — | `apply.sh` reads values only from quoted assignments; each privileged command is argv | targets only from the managed patterns; `install` into fixed folders | before-hash re-checked on the server | no file under `/etc/letsencrypt/{live,archive}` read | — |
| 10 Sites, PHP | — | — | — | — | — | — | — | templates refuse (§4.2) | — | — |
| 11 TLS | — | — | — | — | — | certbot argv | — | domains re-checked | private keys never read | — |
| 12 Services, workers, cron | — | — | — | — | — | supervisor `command` = `bash -lc` + `shellQuote` | logs under `/var/log/<exe>` only | templates refuse (§4.2) | — | — |
| 13 Firewall | — | — | — | — | — | ufw argv; the revert script from fixed text | — | CIDRs parsed with `BlockList` | — | — |
| 14–16 UI | — | — | `isAllowedExternalUrl` for nothing new (Copy only) | diffs and logs as text | — | — | — | — | the env editor's input is `type=password`, cleared after send, never stored in Pinia | — |
| 17 Tests, docs | — | — | — | — | — | the `server-lab` image's sudoers rule is for the test user only | — | — | test secrets are fixtures | base image pinned by digest |
| 18 Upload | — | — | — | — | — | local `git archive` as argv; the tar streamed to `tar -x --no-same-owner --no-overwrite-dir -C <release>` | archive paths: `tar` refuses absolute paths and `..` (GNU default), checked in a test | — | the archive never includes untracked files (`git archive` of a commit) | — |

### 4.2 What each template refuses

The renderer (`changes/templates.ts`) checks every inserted value against its context, and refuses (`INVALID_INPUT`, reason `unsafeValue`, naming the field, never the value) rather than escaping:

| Context | Values | Allowed |
|---|---|---|
| nginx | domains | lowercase LDH labels, at least one dot, ≤ 253, no wildcard (`DeployDomainSchema`) |
| nginx | root, socket, log paths | `[A-Za-z0-9._/-]` (DeployPathSchema plus `<exe>` and the slug) |
| nginx | `client_max_body_size` | `^[1-9][0-9]{0,3}[km]$` |
| PHP-FPM ini | user, group | `^[a-z_][a-z0-9_-]{0,31}$` |
| PHP-FPM ini | version | `^\d+\.\d+$` |
| Supervisor ini | program name | `<exe>-<slug>-<name>`, name `^[a-z0-9][a-z0-9-]{0,31}$` |
| Supervisor ini | `command` | `DeployCommandSchema`, plus no `%` (Supervisor's `%(…)s` expansion), and no space or tab followed by `;` or `#` (inline comments). Written as `/bin/bash -lc '<shellQuote>'`, which Supervisor's shlex splits back into one argument |
| Supervisor ini | `directory`, `environment` | the deploy path; `PATH="<meta>/bin:…"` |
| cron.d | schedule | five fields, each `*` or a list of `n`, `n-m`, `*/s`, `n-m/s` within the field's range |
| cron.d | user | as PHP-FPM's |
| cron.d | command | `DeployCommandSchema`, plus no `%` |
| ufw argv | ports | integers 1–65535 |
| ufw argv | CIDR | `BlockList`-parsed |
| ufw argv | comment | `[A-Za-z0-9 ._-]{0,64}` |
| certbot argv | domains | as nginx |
| certbot argv | email | `z.email()` ≤ 254 |
| `.env` | names | `^[A-Za-z_][A-Za-z0-9_]{0,127}$` |
| `.env` | values | §3.6 |

The worker and cron command lines are the user's own shell, approved in main's box (choice 3). The refusals keep the file format from running something other than what was approved.

### 4.3 The rest of the brief's list

- **Secrets never reach the renderer, logs, change sets or errors:**
  - Change sets hold config files, which hold no secrets: `.env` is never a managed file.
  - Job output is redacted.
  - `deploy.env.*` returns names only.
  - The core logger records job ids, step ids, exit codes and error codes, never output.
- **Each protected environment keeps its approval rung:**
  - Every change set and every env or key write calls `requireApproval` with the design's class.
  - The context is the Project environment when there is one, so team floors apply. Otherwise it is the Server's own tag.
  - `atLeast` only ever raises.
  - Tests per class × tag.

## 5. Contract items (PR 1, 2.29.0)

All additive. Defaults keep stored rows and old project files parsing.

### 5.1 The project file (`applets/deploy/recipe.ts`)

**`DeployRecipe` gains** `source?: 'fetch' | 'upload'` (absent = `fetch`; `upload` needs the `releases` strategy).

**`DeployEnvironmentSettings` gains, all optional:**

| Key | Shape |
|---|---|
| `servers` | `{ host, migrate? }[]` (≤ 16). `host` is a hostname or IP (the `HOSTNAME` rule). Hosts are unique case-insensitively, and at most one is `migrate: true` |
| `site` | `{ domains: string[] (1–20, unique), php?: '8.3', tls: 'letsencrypt' \| 'none' (default 'none'), clientMaxBodySize: string (default '64m') }` |
| `workers` | `{ name, command, processes (1–32, default 1) }[]` (≤ 20), names unique |
| `schedule` | `boolean` (default false) |
| `cron` | `{ name, schedule, command }[]` (≤ 20), names unique |

The new schemas are `DeployDomainSchema`, `DeployWorkerCommandSchema`, `DeployCronCommandSchema` and `DeployCronScheduleSchema`. They hold §4.2's rules, so the Recipe form validates exactly as the renderer does.

### 5.2 `main.confirmProgram` (`main.ts`)

`deployRecipe`'s `recipe` gains:
- `processes?: { kind: 'worker' | 'cron'; name: string; command: string; schedule: string | null }[]` (≤ 41), listed as "Keeps running" and "On a schedule";
- `uploadFrom?: string | null`: the local Project folder an `upload` recipe archives, shown as "Uploads from".

`apps/desktop`'s box and its test are in PR 1's lane, as #159's were.

### 5.3 Targets and runs (`targets.ts`, `runs.ts`, `errors.ts`, `events.ts`)

**Targets:**
- `DEPLOY_TARGET_PROBLEMS` += `serverMissing`, `serverNotListed`.
- `DeployTarget.servers: { id, name, host, migrate }[]` (default `[]`). `server` stays: the only Server, or the migrate one.

**Steps:** `DEPLOY_STEP_ID_PATTERN` += `upload`.

**Runs:**
- `DeployRunServer`: `{ serverId: string | null, serverName, migrate, state, releaseId, previousReleaseId, sha, failedStep, revertedTo, live, steps: DeployStep[] }`.
  - `state` is `pending | preparing | prepared | preswitch | waiting | switching | succeeded | failed | cancelled | reverted`.
  - `DeployRun.servers: DeployRunServer[]` (default `[]` for one Server).
- `DeployRunSummary` gains `serverCount` (default 1) and `partial` (default false).

**Plans:**
- `DeployPlan.servers: { serverId, serverName, releaseId, previous, migrate }[]` (default `[]`).
- `DeployPlan.gates: ReleaseGateResult[]` (default `[]`).
- `DeployPlan.upload: { bytes } | null` (default null).
- `DeployWarning` += `gateNotMet`.

**Timeline:** `DeployTimelineData` gains `servers?: string[]` and `gates?`.

**Events:** `deploy.run.output` and `deploy.run.step` gain `serverId?` (absent: the migrate Server).

**Method changes:**
- `deploy.approve` gains `overrideReason?`.
- `deploy.rollback` takes exactly one of `releaseId`, `undoDeployId` and `toDeployId`.
- `deploy.inspect`, `deploy.releases.list`, `deploy.lock.break` and `deploy.runs.log` gain `serverId?`.

**New method:** `deploy.runs.recent { limit: 1–20, default 5 }` → `{ runs: DeployRunSummary[] }`.

**`DEPLOY_REASONS` +=** `serverMissing`, `serverNotListed`, `overrideReasonRequired`, `envMissing`, `unsupportedEnvValue`, `repoKeyExists`, `hostKeyChanged`, `noRepositoryHost`.

### 5.4 Gates and protection (`gates.ts` new, `protection.ts`)

- `ReleaseGateMode`, `ReleaseGateState`, `ReleaseGateRequest` and `ReleaseGateResult`, with their schemas (§3.10).
- `RUNG_SOURCES` += `gate`.
- `ApprovalRequest.atLeastFrom?: 'gate'`. `requireApproval` ignores it until 15.8. The mock ignores it too.

### 5.5 `.env` and the deploy key (`applets/deploy/env.ts` new)

| Method | Params → result |
|---|---|
| `deploy.env.keys` | `{ projectId, environmentKey, serverId? }` → `{ file, exists, keys: { name, empty }[] (≤ 500), truncated }` |
| `deploy.env.set` | `{ …, changes: { name, secret: string \| null }[] (1–100; secret ≤ 16 KiB) }` → void. `write` rung |
| `deploy.env.changedSince` | `{ deployId, serverId? }` → `{ baseline: { releaseId, deployId \| null } \| null, added, removed, changed }` (names) |
| `deploy.repoKey.get` | `{ projectId, environmentKey, serverId? }` → `{ key: { publicKey, fingerprint, comment } \| null, host: { name, port, known, fingerprints } \| null }` |
| `deploy.repoKey.create` | same params → `{ publicKey, fingerprint, comment }`. `write` rung |
| `deploy.repoKey.trustHost` | `{ …, fingerprint }` → void. `write` rung |

### 5.6 Server state, change sets and jobs (`applets/deploy/server.ts` new)

| Method | Params → result |
|---|---|
| `deploy.servers.probe` | `{ serverId }` → `ServerProbe`: `os { id, version, pretty } \| null`, `supported`, `uptimeSeconds`, `load [3]`, `memory { totalKb, availableKb }`, `disk { totalKb, freeKb }`, `privilege: 'root' \| 'sudo' \| 'sudoPassword' \| 'none'`, `home`, `php: { version, fpm: 'active' \| 'inactive' \| 'missing', cliDefault }[]`, `services: { id, installed, active, version }[]`, `tools { nginx, supervisor, certbot, ufw }`, `probedAt` |
| `deploy.servers.state` | `{ serverId }` → `{ files: ManagedFile[], sites: ManagedSite[], workers, cron, firewall: { active, defaultIncoming, rules: FirewallRule[] } \| null, certificates: { name, domains, expiresAt }[] \| null, environments: { projectId, environmentKey, projectName }[] }` |
| `deploy.changes.plan` | `{ serverId, request: ServerChangeRequest }` → `ServerChangeSet` |
| `deploy.changes.apply` | `{ changeSetId, hash }` → `{ jobId }` |
| `deploy.changes.discard` | `{ changeSetId }` → void |
| `deploy.jobs.list` | `{ serverId, cursor?, limit }` → `{ jobs: ServerJobSummary[], nextCursor }` |
| `deploy.jobs.get` | `{ jobId }` → `ServerJob` (re-attaches a detached job) |
| `deploy.jobs.watch` / `unwatch` | `{ jobId }` → void |
| `deploy.jobs.cancel` | `{ jobId }` → void |
| `deploy.jobs.log` | `{ jobId, offset }` → `{ text, nextOffset, complete }` |

**`ServerChangeRequest`,** discriminated by `area`:
- `site { projectId, environmentKey, action: 'apply' | 'remove' }`
- `tls { projectId, environmentKey, action: 'issue' | 'remove', email? }`
- `php { version, action: 'install' | 'remove' | 'cliDefault' }`
- `service { service: 'mysql' | 'mariadb' | 'postgresql' | 'redis', action: 'install' | 'remove' | 'start' | 'stop' | 'restart' }`
- `workers { projectId, environmentKey, action: 'apply' | 'remove' | 'restart' }`
- `cron { projectId, environmentKey, action: 'apply' | 'remove' }`
- `firewall { action: 'apply', rules } | { action: 'enable' | 'disable' }`
- `keepLive { path }`

**Change sets:**
- `ServerChangeSet`: `{ changeSetId, serverId, serverName, request, operations: ServerOperation[] (≤ 200), riskClass, rung: DeployRungInfo, context, hash, serverReaches, warnings, createdAt, expiresAt }`.
- `ServerOperation`, one of:
  - `file { path, owner, group, mode, before, beforeHash, after, diff (≤ 256 KiB), drift }`;
  - `command { argv (≤ 64 × 4 KiB), sudo, why }`, where `why` is `validate | reload | install | remove | start | stop | restart | enable | link | issue | firewall | other`;
  - `packages { install, remove, sources }`.
- `ServerChangeWarning`: `handEditedOverwritten`, `foreignFile`, `packagesStay`, `dataStays`, `dnsNotHere`, `acmeNeedsPort80`, `appUserSudo`, `sshRestricted`, `firewallInactive`.

**Managed files:**
- `ManagedFile`: `{ path, area, drift: 'none' | 'handEdited' | 'outOfDate' | 'missing' | 'foreign', projectLabel, environmentKey }`.
- `FirewallRule` as in §3.5.

**Jobs:**
- `ServerJobSummary`: `{ jobId, serverId, serverName, area, action, projectId, environmentKey, state, startedAt, finishedAt, failedStep, reverted }`.
  - `state` is `running | waitingGuard | succeeded | failed | reverted | cancelled | detached`.
  - `projectId` and `environmentKey` are null for a server-level job.
- `ServerJob`: `ServerJobSummary` plus `{ steps: ServerJobStep[], changeSet, error, failedTail }`.
- `SERVER_JOB_STEP_IDS`: `lock`, `verify`, `packages`, `files`, `validate`, `commands`, `reload`, `revert`, `guard`, `unlock`.

**Events:**
- `deploy.job.changed { job }` (broadcast);
- `deploy.job.step { jobId, step }` and `deploy.job.output { jobId, stepId, text }` (origin and watchers; output ≤ 64 KiB, documented like deploy output).

**`DEPLOY_SERVER_REASONS`:** `sudoRequired`, `unsupportedOs`, `notLinked`, `noSite`, `notManaged`, `firewallLockout`, `firewallReverted`, `phpInUse`, `appUserRoot`, `serverLocked`, `changedSincePlan`, `unsafeValue`, `toolMissing`.

### 5.7 Elsewhere

- **`timeline.ts`:** `TIMELINE_KINDS` += `serverChange`, with `ServerChangeTimelineData { jobId, server, area, action, files: string[], outcome }`.
- **`handoffs.ts`:**
  - `database.openSqlReview` becomes final, `link: false`;
  - add `deploy.openServer { serverId, jobId? }` (`link: true`).
- **`version.ts`:** 2.29.0 (or the next free minor at merge).

**The mock** (`packages/mock-core/src/applets/deploy/`) implements every new method and event. The `deploy` scenario gains:
- an environment `fleet` linked to two new Servers, `web-1` and `web-2`, with `servers` naming both and `migrate` on `web-1`, and team floor `deploy: typed`;
- a probe and a state for `shop-staging` (a site, a pool, one worker, the scheduler, ufw with three rules, one `handEdited` file and one `outOfDate` file);
- a TLS certificate;
- a job history;
- `.env` keys;
- no deploy key, until created.

The mock's guard refuses rules without `allow 22/tcp`, so the UI can show the refusal. Contract cases cover each method on the mock, `mockOnly: '<PR>'` for the core.

## 6. PRs in order

```
PR 1 contract (15.7 + 15.16 mock) ─┬─► PR 2 runner stages ─► PR 3 targets/plans/records ─► PR 4 coordinated switch ─► PR 18 upload
                                   │                     └─► PR 5 .env and deploy key
                                   ├─► PR 6 database sql-review
                                   ├─► PR 7 hand-off UI
                                   ├─► PR 8 probe + jobs ─► PR 9 change-set engine ─┬─► PR 10 sites, PHP ─► PR 11 TLS
                                   │                                                ├─► PR 12 services, workers, cron
                                   │                                                └─► PR 13 firewall
                                   ├─► PR 14 Server page shell ─► PR 15 Server page sections
                                   └─► PR 16 several Servers UI, env editor, deploy key, Home
PR 17 server-lab, integration, e2e, docs: after PRs 10–13 (container and integration) and 15–16 (e2e specs)
```

**Parallelism:**
- After PR 1, these can run at once: PR 2, PR 6, PR 7, PR 8, PR 14 and PR 16. At most four at a time: start PR 2, PR 8, PR 14 and PR 6.
- PRs 10, 12 and 13 run in parallel after PR 9.
- **Shared files:**
  - `runner/stage.sh` (PRs 2, 5 and 18): PR 5 starts after PR 2.
  - `runs.ts` (PRs 3, 4 and 18): serial.
  - `service.ts` (PRs 3, 5, 8 and 9): each adds one block.
  - `DeploySidebar.vue` is PR 14's; PR 16 doesn't touch it.

Sizes: S ≈ half a day, M ≈ a day, L ≈ two days.

### PR 1 — Contract 2.29.0 (15.7, with 15.16's mock and contract cases) — L

Title: `feat(contracts): deploy Phase 2 (2.29.0, DEPLOY-15 to DEPLOY-30)`.

**Lane:**
- `packages/contracts/src/applets/deploy/**`;
- `packages/contracts/src/{gates,protection,main,timeline,handoffs,methods,events,index,version}.ts` and their tests;
- `packages/mock-core/src/applets/deploy/**` and the `deploy` scenario's fixtures;
- core stubs: `packages/core/src/applets/deploy/handlers/{servers,changes,jobs,env,repo-key}.ts` (`UNSUPPORTED` naming their PRs) and the new fields' defaults in the existing handlers;
- `apps/desktop`'s confirm-program box and its test;
- `test/contract/deploy.contract.ts`, and a new `test/contract/deploy-server.contract.ts`.

- [ ] **Task 1: tests first.**
  - `recipe.test.ts`: §5.1, accepted and refused, including review focus 1.
  - `server.test.ts`: every request variant, the operation caps, `FirewallRule`'s CIDRs.
  - `env.test.ts`: names, the `secret` field, caps.
  - `gates.test.ts`.
  - The parity lines in `types.test.ts`.
  - `catalog.test.ts`: the method and event counts.
  - `handoffs.test.ts`: `openSqlReview` isn't a link; `openServer` is.
  - A test that no `deploy.*` params schema has a secret-named key but `deploy.env.set`'s `secret`.
- [ ] **Task 2: the schemas and types** of §5.
- [ ] **Task 3: main's box** lists `processes` and `uploadFrom`. Its test checks the text.
- [ ] **Task 4: the mock and its scenario** (§5.7), with `mock-core/test/deploy/{fleet,server,env}.test.ts` and `every-method.test.ts`.
- [ ] **Task 5: the contract cases,** `mockOnly` per PR.

### PR 2 — Runner: `preswitch` and `switch` stages (15.9a) — S

Title: `feat(deploy): preswitch and switch stages for several Servers (DEPLOY-15)`.

**Lane:** `packages/core/src/applets/deploy/runner/{types,script,stage.sh,runner,layout}.ts`, and `packages/core/test/deploy/{script,stage}.test.ts` with their goldens.

- [ ] **Tests first:**
  - goldens for `preswitch` (migrate Server and other Server) and `switch`;
  - `StageInput.migrate: false` drops `pretend` from prepare and `migrate` from preswitch;
  - the existing goldens don't change;
  - `stage.test.ts` runs prepare → preswitch → switch with the local bash, and checks the lock stays `activating` between the two stages.
- [ ] **Build:** the two stage builders from the existing step functions in `stage.sh`, with no copy of the step code.

### PR 3 — Core: targets, plans and records for several Servers (15.9b) — M

Title: `feat(deploy): environments with several Servers (DEPLOY-15)`.

**Lane:**
- `packages/core/src/applets/deploy/{targets,plan,records,inspect,server,service,timeline}.ts` and its handlers;
- `store/migrations/<next>-deploy-servers.sql` (`servers_json` on `deploy_runs`);
- `store/sqlite/deploy-runs.ts` (may touch `store/types.ts`);
- `packages/core/test/deploy/service/{targets,plan}.test.ts`.

- [ ] **Tests first:**
  - `servers` matching: case, missing, not listed, migrate default;
  - `DeployTarget.servers`;
  - `serverId` on inspect, releases, lock break and log (default and unknown);
  - the plan hash covers every Server's scripts;
  - stored runs without `servers_json` read back with `[]`.
- [ ] **Build.**

### PR 4 — Core: the coordinated switch (15.9c) — M

Title: `feat(deploy): prepare together, switch together, roll back all (DEPLOY-15)`.

**Lane:** `packages/core/src/applets/deploy/{runs,fleet,active}.ts`, `packages/core/test/deploy/service/fleet.test.ts`, and the contract cases' `mockOnly` for runs.

- [ ] **Tests first** (`fleet.test.ts`, the fake server with two Servers):
  - one plan, one approval;
  - the SHAs disagree → `failed` before approval, both cleaned up;
  - one prepare fails → the other's prepare is cancelled and cleaned up;
  - preswitch fails on one → no switch anywhere, `migrationsNotUndone` when `migrate` ran;
  - a slow Server: the other's `switch` doesn't start before it;
  - one switch fails → `partial`, then **Roll back all** (`undoDeployId`);
  - `toDeployId`;
  - re-attach at the barrier continues;
  - cancel at the barrier cleans up every leg;
  - one Server locked → no leg runs.
- [ ] **Build:** `fleet.ts` drives one leg per Server with the runner. A one-Server run keeps today's code path.

### PR 5 — Core: `.env` keys, editor, changed since, and the deploy key (15.10a, 15.15 core) — M

Title: `feat(deploy): write-only .env keys, keys changed since, deploy key (DEPLOY-17, DEPLOY-18, DEPLOY-19)`.

**Lane:**
- `packages/core/src/applets/deploy/{env,repo-key}.ts`, their handlers, and `runner/{stage.sh,env-keys.awk}` (the snapshot and `GIT_SSH_COMMAND`);
- `inspect.ts` (the `repository` check uses the key);
- `packages/core/test/deploy/{env-keys,env-write,repo-key}.test.ts`, which run the scripts with the local bash and awk and are skipped on Windows.

- [ ] **Tests first:**
  - **Listing:** the keys parse like `mask.awk`.
  - **Writing:**
    - each awkward value of review focus 1 and 6 round-trips;
    - phpdotenv from the fixture Laravel app's `vendor` reads the file back the same (skipped without `php`);
    - a value never appears in the spawned command or in any error;
    - the mode is kept;
    - a refused value names its key only.
  - **Snapshots:** changed, added and removed against a snapshot; `baseline: null`.
  - **The deploy key:**
    - `create` refuses an existing key;
    - no script reads `deploy_key`;
    - `trustHost` appends only the matching key, and refuses a changed one;
    - `fetch` uses the key when it exists (golden).
  - **The rung:** each write walks `write`, with team floors.
- [ ] **Build.**

### PR 6 — `database`: the SQL review tab (15.10b) — S

Title: `feat(database): a read-only review of SQL that runs on deploy (DEPLOY-16)`.

**Lane:** `packages/app/src/applets/database/features/sql-review/**` (its feature, locale and README), and `packages/app/test/browser/sql-review.spec.ts`.

- [ ] **Tests first:**
  - the command opens a tab with the banner, the statements and the flags;
  - there is no run control;
  - **Open as a query** opens an unsaved query tab and runs nothing;
  - a flag index past the end is ignored;
  - axe.
- [ ] **Build:** registers `database.openSqlReview`, which resolves `targetId` to the environment's connection. Without one, the tab still shows, and **Open as a query** is disabled.

### PR 7 — UI: Open in {applet.database} and investigating a failed deploy (15.10c) — S

Title: `feat(deploy): migration hand-off and failed-deploy investigation (DEPLOY-16, DEPLOY-17)`.

**Lane:** `packages/app/src/applets/deploy/features/deploys/**` (`PlanPanel.vue`, `RunView.vue`, a new `InvestigatePanel.vue`, `composables/frames.ts`), and the `deploy.spec.ts` cases.

**Test ids:**
- `deploy.plan.openInDatabase`;
- `deploy.run.investigate.{database,scratchpad,envKeys}`;
- `deploy.run.frame.<n>`.

- [ ] **Tests first:**
  - `frames.test.ts`: both PHP frame forms, paths outside the release ignored;
  - hidden actions when commands are missing (`handoffs.test.ts`);
  - browser: the changed keys show names only.
- [ ] **Build.**

### PR 8 — Core: the probe and detached jobs (15.11a) — L

Title: `feat(deploy): server probe and detached jobs (DEPLOY-21, DEPLOY-22)`.

**Lane:**
- `packages/core/src/servers/probe.ts` with its test (lane amendment, shared core);
- `packages/core/src/applets/deploy/runner/{detached,runner}.ts` (the extraction, no behaviour change);
- `packages/core/src/applets/deploy/jobs/**` (records, events, re-attach, privilege) and handlers `servers.ts` (`probe`) and `jobs.ts`;
- `store/migrations/<next>-server-jobs.sql` and `store/sqlite/server-jobs.ts` (may touch `store/types.ts`, `store/sqlite/index.ts`);
- `packages/core/test/deploy/jobs/**`.

- [ ] **Tests first:**
  - **The probe:**
    - the script's goldens;
    - parsing against recorded outputs of Ubuntu 24.04, Debian and Alpine (unsupported);
    - `sudoPassword` from `sudo -n`'s message;
    - every field capped;
    - a forged marker is ignored.
  - **The extraction:** every existing runner test is unchanged and green.
  - **Jobs:**
    - start, follow, cancel, attach and the detached state against the fake session;
    - the store round trip, pruned to `deploy.historyLimit` per Server.
- [ ] **Build.**

### PR 9 — Core: the change-set engine (15.11b) — L

Title: `feat(deploy): change sets with managed headers, drift, validation and revert (DEPLOY-22, DEPLOY-23)`.

**Lane:**
- `packages/core/src/applets/deploy/changes/{plan,hash,header,drift,script,apply.sh,templates,areas/keep-live}.ts`;
- `packages/core/src/util/line-diff.ts` with its test;
- `plan.ts` (`recipeChanged` uses the line diff);
- handlers `changes.ts` and `servers.ts` (`state`);
- `packages/core/test/deploy/changes/**`.

- [ ] **Tests first:**
  - **The header:** parse, write, and a rename-proof hash.
  - **Drift:** all five states.
  - **The line diff:** order, context, the size cap.
  - **The hash:** it covers every operation field.
  - **The rung:** per class × tag, with the context as the environment or the Server's tag.
  - **`apply-script.test.ts`,** with the local bash and a fake `sudo` (a function that runs the argv):
    - `verify` refuses a changed file, with nothing written;
    - a failing validator restores every file;
    - a failing reload restores and reloads;
    - cancel after `files` restores;
    - the lock is taken over only when its owner is gone;
    - nothing outside the plan's paths is touched.
  - **Keep live:** it rewrites only the header.
- [ ] **Build.**

### PR 10 — Core: sites and PHP (15.12a) — M

Title: `feat(deploy): nginx sites, PHP-FPM pools and PHP versions (DEPLOY-24)`.

**Lane:** `changes/areas/{site,php}.ts`, `changes/templates/{nginx-site.conf,fpm-pool.conf}`, and `packages/core/test/deploy/changes/{site,php}.test.ts`.

- [ ] **Tests first:**
  - rendered-file goldens with and without TLS;
  - every §4.2 refusal for nginx and PHP-FPM;
  - `appUserRoot` and `appUserSudo`;
  - `phpInUse`;
  - remove leaves the other Project's site;
  - logs under `/var/log/nginx`;
  - `$realpath_root`.
- [ ] **Build.**

### PR 11 — Core: TLS (15.12b) — M

Title: `feat(deploy): Let's Encrypt through certbot on the server (DEPLOY-25)`.

**Lane:** `changes/areas/tls.ts`, the renewal hook template, and `packages/core/test/deploy/changes/tls.test.ts`.

- [ ] **Tests first:**
  - certbot's argv, with and without an email;
  - `dnsNotHere` and `acmeNeedsPort80`;
  - a failed certbot changes no file;
  - certificates listed without reading `live/` or `archive/`;
  - remove.
- [ ] **Build.**

### PR 12 — Core: services, workers and cron (15.13) — M

Title: `feat(deploy): services, Supervisor workers and cron (DEPLOY-26, DEPLOY-27)`.

**Lane:** `changes/areas/{services,workers,cron}.ts`, their templates, `recipe-approval.ts` (processes in the key and the box), and `packages/core/test/deploy/changes/{services,workers,cron}.test.ts` with `recipe.test.ts`.

- [ ] **Tests first:**
  - the refusals of review focus 1 and 4;
  - Supervisor's shlex round trip of `bash -lc '<quoted>'` (a recorded table of commands and their split);
  - cron's schedule ranges;
  - a cron file name with no `.`;
  - `dataStays`;
  - a changed worker line asks main again;
  - a workers change set refuses `recipeNotApproved`.
- [ ] **Build.**

### PR 13 — Core: the firewall and its lockout guard (15.14) — M

Title: `feat(deploy): ufw with the lockout guard and a timed revert (DEPLOY-28)`.

**Lane:** `changes/{guard.ts,areas/firewall.ts}`, `jobs/guard.ts` (the fresh-session cancel), and `packages/core/test/deploy/changes/{guard,firewall-script,firewall-apply}.test.ts`.

- [ ] **Tests first:**
  - **The guard (`guard.test.ts`):** IPv4 and IPv6, first match wins, `limit`, a deny before an allow, the default policy, ports other than 22, `sshRestricted`.
  - **The script:** arm before any `ufw` argv; the revert text restores both files; delete order.
  - **Apply:**
    - the `kill` only over a second session;
    - no fresh session → `reverted`;
    - the revert pid checked with `ps` before `kill`;
    - a core restart while `waitingGuard` → re-attach, then a fresh-session check.
- [ ] **Build.**

### PR 14 — UI: the Server page shell and change-set review (15.15a) — L

Title: `feat(deploy): the Server page, its Overview, Activity and change-set review (DEPLOY-21, DEPLOY-22)`.

**Lane:**
- `packages/app/src/applets/deploy/features/servers/**` (feature, `ServerView.vue`, `OverviewTab.vue`, `ActivityTab.vue`, `JobView.vue`, `ChangeSetSheet.vue`, `UnifiedDiff.vue`, stores, locales, README);
- `deploys/components/DeploySidebar.vue` (the Servers group, which runs `deploy.openServer`);
- `packages/app/test/browser/deploy-server.spec.ts`.

**Test ids:**
- `deploy.sidebar.server.<serverId>`;
- `deploy.server.tabs.{overview,sites,php,services,workers,cron,firewall,activity}`;
- `deploy.server.probe.refresh`;
- `deploy.changes.operation.<n>`, `deploy.changes.apply`, `deploy.changes.discard`;
- `deploy.job.row.<jobId>`, `deploy.job.step.<stepId>`, `deploy.job.cancel`.

- [ ] **Tests first:**
  - the sheet's operations and warnings;
  - a diff rendered as text, never HTML;
  - the rung line;
  - `sudoRequired`'s empty state with its hint;
  - a job's steps stream;
  - keyboard walk and axe.
- [ ] **Build.** Registers `deploy.openServer` and the tab type `deploy.server`.

### PR 15 — UI: the Server page's sections (15.15b) — L

Title: `feat(deploy): sites, PHP, TLS, services, workers, cron and firewall on the Server page (DEPLOY-23 to DEPLOY-28)`.

**Lane:** `features/servers/components/{SitesTab,PhpTab,ServicesTab,WorkersTab,CronTab,FirewallTab,DriftBadge,RuleEditor}.vue` and their tests, plus `deploy-server.spec.ts` cases.

**Test ids:**
- `deploy.server.site.<envKey>.{apply,remove,tls}`, `deploy.server.drift.<n>.{apply,keepLive}`;
- `deploy.server.php.<version>.{install,remove,cliDefault}`;
- `deploy.server.service.<id>.<action>`;
- `deploy.server.workers.<envKey>.{apply,restart}`, `deploy.server.cron.<envKey>.apply`;
- `deploy.server.firewall.rule.<n>`, `deploy.server.firewall.{add,apply,enable}`.

Each section lists live state with drift badges. Every edit ends in **Review changes**. Project-file settings show read-only, with **Edit in recipe** (`deploy.openTarget`).

- [ ] **Tests first:**
  - drift's two actions;
  - `firewallLockout` shown with its address and port;
  - the TLS email isn't kept after the sheet closes;
  - axe in both themes.
- [ ] **Build.**

### PR 16 — UI: several Servers, the `.env` editor, the deploy key, Home (15.15c) — M

Title: `feat(deploy): several Servers, .env keys, deploy key and recent deploys (DEPLOY-15, DEPLOY-18, DEPLOY-19, DEPLOY-20)`.

**Lane:** `features/deploys/**`:
- the Recipe form's environment fields: `servers`, `site`, `workers`, `schedule`, `cron`;
- the run view's per-Server columns, the barrier line and **Roll back all**;
- an Environment tab with the `.env` keys and the deploy key;
- the Home section;
- `deploy.spec.ts` cases.

**Test ids:**
- `deploy.recipe.{servers,site,workers,schedule,cron}.*`;
- `deploy.run.server.<serverId>`, `deploy.run.rollbackAll`;
- `deploy.tabs.environment`, `deploy.env.key.<name>`, `deploy.env.{add,save}`, `deploy.repoKey.{create,copy,trustHost}`;
- `home.section.deploys` (shell).

- [ ] **Tests first:**
  - the env value field is cleared after save and never in a store;
  - the recipe validation of review focus 1;
  - the partial run's **Roll back all**;
  - the Home section's rows and link.
- [ ] **Build.**

### PR 17 — `server-lab`, integration, e2e and docs (15.16b) — M

Title: `test(deploy): server-lab, Phase 2 integration and e2e specs, docs (DEPLOY-15 to DEPLOY-29)`.

**Lane:**
- `test/env/server-lab/**`, its `docker-compose.yml` block and its README section;
- `packages/core/test/integration/{deploy-server,deploy-fleet}.integration.test.ts`;
- `e2e/specs/deploy-server.spec.ts`, `e2e/pages/deploy.ts`, `e2e/seed/deploy.ts`;
- `e2e/manual-checks.yaml`, the `e2e/TRACEABILITY.md` rows, `e2e/traceability/requirements.json`;
- `docs/site/deploy/*.md`.

**`server-lab`:** Ubuntu 24.04, pinned by digest.
- nginx, PHP 8.3-FPM, Supervisor and cron run under supervisord.
- It has git, curl and Composer, so it is also a deploy target.
- `sudo` NOPASSWD for the test user.
- A `systemctl` shim maps `reload`, `restart`, `enable` and `is-active` onto supervisord and `nginx -s reload`.
- ufw isn't usable in a container: the firewall stays a manual check, as the design says.

**Integration (dev run only):**
- each area's apply, drift, Keep live, a failed validation's revert, and the lock;
- a fleet deploy to `php-app` and `server-lab`, with **Roll back all**.

**e2e scenarios (written, not run):**
1. probe;
2. a site with a hand edit shown and kept;
3. a worker and the scheduler;
4. the env editor;
5. a two-Server deploy.

**Manual checks:** the firewall and its revert on a Multipass VM, TLS on a public VM, a real git host through the deploy key and host trust, and the Windows run.

### PR 18 — The `upload` source (DEPLOY-29) — M

Title: `feat(deploy): upload a release from this machine instead of a server-side fetch (DEPLOY-29)`.

**Lane:**
- runner (`upload` step in prepare; `tar -x --no-same-owner` into the release);
- `runs.ts` (stream `git archive --format=tar <sha>` of the local commit over the session before prepare);
- `recipe-approval.ts` (`uploadFrom` in the key and the box);
- the Recipe form's source control;
- `packages/core/src/util/local-git.ts`: `sites`' `gitBinary` and `gitEnv` moved to shared core, imported by both. Lane amendment, no behaviour change for `sites`.

- [ ] **Tests first:**
  - the archive is of a commit, never the working tree;
  - its size is in the plan;
  - absolute and `..` members are refused (a crafted tar);
  - the approval key changes with the source;
  - `upload` needs the `releases` strategy.
- [ ] **Build.**

## 7. Questions for the maintainer (the build uses the default unless you say otherwise)

| # | Question | Default |
|---|---|---|
| Q1 | Which user runs the app (pool, workers, cron)? | **The deploy path's owner, never root.** The change set warns `appUserSudo` when that user has passwordless sudo, and the docs recommend a separate deploy user. Alternatives: refuse that case; or always a separate system user per site (file permissions get harder) |
| Q2 | Managed file names | **`<exe>-<slug of the deploy path>`**: shared by the team, unique on the server, no `.` for cron. The design's `<exe>-<project>-<env>` differs per teammate |
| Q3 | MySQL version | **Ubuntu's archive** (8.0 on 24.04, as the archive moves on). Alternative: Oracle's apt repository for 8.4, one more third-party source |
| Q4 | Several Servers resolving different commits | **Fail before approval and say so.** Alternative: resolve the SHA once with `git ls-remote` on the migrate Server, then prepare that SHA everywhere |
| Q5 | Trusting the git host's key on the server | **Explicit:** `ssh-keyscan` on the server, the fingerprints shown, and only the confirmed key appended. Alternatives: `StrictHostKeyChecking=accept-new` (trust on first use); leave it manual as in Phase 1 |
| Q6 | Let's Encrypt account email | **Optional per issue, never stored by {brand}** (certbot keeps it on the server). Without one: `--register-unsafely-without-email` |
| Q7 | The `upload` source | **Build it last (PR 18), off by default.** Alternative: drop it from Phase 2, contract included |
| Q8 | "Adopt existing checkout" (§3.3) | **Phase 3**, beside provisioning's adoption |
| Q9 | Worker and cron lines in main's "Run a program?" box | **Yes.** Every environment asks once more after PR 12 |
| Q10 | Multi-line `.env` values | **Refused** (single-line only). Alternative: write them double-quoted with `\n` |
| Q11 | `database.openSqlReview` as a link | **Not a link** (it carries SQL). `deploy.previewMigrations` is the link |
| Q12 | Cron syntax | **Five numeric fields**, with no names and no `@` macros |
| Q13 | Lane amendments | **Approve:**<br>• `packages/core/src/servers/probe.ts` (PR 8);<br>• `packages/contracts/src/gates.ts` and `apps/desktop`'s box (PR 1);<br>• `database`'s `features/sql-review/` (PR 6, already approved);<br>• `test/env/server-lab/**` and its compose block (PR 17);<br>• `packages/core/src/util/{line-diff,local-git}.ts` (PRs 9 and 18, with `sites`' import change);<br>• the store migrations (PRs 3 and 8) |
| Q14 | Where change sets lock and log | **`/run/lock/<exe>-server/`** (root, cleared at reboot) and `~/.<exe>/jobs/<jobId>/` in the SSH user's home |
| Q15 | The requirement ids | **DEPLOY-15 to DEPLOY-30** as in §1.2 edit 1 |

## 8. Requirement coverage

| Id | PRs | Unit / contract | Browser | e2e / integration |
|---|---|---|---|---|
| DEPLOY-15 | 1, 2, 3, 4, 16 | `fleet.test.ts`, `stage.test.ts`, contract | `deploy.spec.ts` | `deploy-fleet.integration`, e2e 5 |
| DEPLOY-16 | 1, 6, 7 | `handoffs.test.ts` | `sql-review.spec.ts`, `deploy.spec.ts` | — |
| DEPLOY-17 | 5, 7 | `env-keys.test.ts`, `frames.test.ts` | `deploy.spec.ts` | — |
| DEPLOY-18 | 5, 16 | `env-write.test.ts` | `deploy.spec.ts` | e2e 4 |
| DEPLOY-19 | 5, 16 | `repo-key.test.ts` | `deploy.spec.ts` | manual (real git host) |
| DEPLOY-20 | 1, 16 | contract (`runs.recent`) | `deploy.spec.ts` | — |
| DEPLOY-21 | 8, 14 | `probe.test.ts` | `deploy-server.spec.ts` | e2e 1 |
| DEPLOY-22 | 8, 9, 14 | `apply-script.test.ts`, `jobs/*` | `deploy-server.spec.ts` | `deploy-server.integration` |
| DEPLOY-23 | 9, 15 | `drift.test.ts`, `header.test.ts` | `deploy-server.spec.ts` | e2e 2 |
| DEPLOY-24 | 10, 15 | `site.test.ts`, `php.test.ts` | `deploy-server.spec.ts` | integration |
| DEPLOY-25 | 11, 15 | `tls.test.ts` | `deploy-server.spec.ts` | manual (public VM) |
| DEPLOY-26 | 12, 15 | `services.test.ts` | `deploy-server.spec.ts` | integration |
| DEPLOY-27 | 12, 15 | `workers.test.ts`, `cron.test.ts` | `deploy-server.spec.ts` | integration, e2e 3 |
| DEPLOY-28 | 13, 15 | `guard.test.ts`, `firewall-*.test.ts` | `deploy-server.spec.ts` | manual (Multipass VM) |
| DEPLOY-29 | 1, 18 | `upload.test.ts` | `deploy.spec.ts` | — |
| DEPLOY-30 | 1 (shapes); 15.8 later | `gates.test.ts` | — | — |

# Local sites (`sites`) — run a branch (WPs 13.6 and 13.7) implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Write each task's tests first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Superset task ROB-158. 13.6 (only what 13.7 needs) is its own contract PR (#160) from `origin/dev`; 13.7 is built on top of it and merges after it.

**Goal:** `sites.branches.plan`, `apply`, `cancel` and `get` in the core (SITES-8, SITES-9): "Run branch feature-x" creates a git worktree beside the Project, writes its own `.env`, gives it its own database (SQLite file, or MySQL, MariaDB or Postgres through the environment's linked `database` connection and the SQL safety gate), installs dependencies, migrates and seeds, runs the recipe's setup and build commands once approved, and starts the branch site through 13.3's supervisor. `review`'s "test this pull request" runs on it.

**Spec:** `docs/superpowers/specs/2026-10-20-sites-applet-design.md` §4.3, §4.6–§4.9, §9, D5, D6, D8, D9, D12, with its coordinator approval; `briefs/sites-phase1-reviews.md` (ref rules, `cancel`'s origin, `branch.run`, `progress.detail`).

**Tech stack:** TypeScript, zod 4, Vitest, the user's own `git`, `composer` and package manager as child processes. No new dependencies.

---

## 1. Work packages and order

| WP | Title | Branch | Depends on |
|---|---|---|---|
| **13.6** (slice) | Contracts: `main.confirmProgram`'s `siteCommand` use, `EgressSource` `{ kind: 'site', id }`, and the compile fixes they need in main, the app and the core's ledger | `contracts/sites-run-branch` | — |
| **13.7** | Core: run branch (plan, apply, cancel, get), worktrees, `.env`, dependencies, branch database through the gate, migrate and seed, recipe commands, start, remove, reset; timeline and notifications | `wp/sites-13.7-build` | 13.6 slice, 13.3 |

## 2. Builder's choices

The spec made the design calls. Where it left a choice, or where the code already answers, these are the calls made here.

1. **13.6 is cut to what 13.7 needs.** It adds `'siteCommand'` to `main.confirmProgram`'s `use` (D8: the project file's `sites.branch.setup` and `build` commands are approved once per exact list) and `{ kind: 'site'; id }` to `EgressSource` (§4.8: `git fetch`'s remote host in the Network ledger). The rest of 13.6 waits for the WPs that use it: the project file's `sites` section schema and recipe methods (13.8), the router and container settings (13.9, 13.10), `code`'s `site` target (13.13), `database.openConnection`'s `database` (13.14).
2. **No `SafetyOrigin 'sites'`.** The spec decided it "as `structure`". Branch databases are created and dropped through the core's structure service (`createDatabase`, `dropObject` on a `database` ref), which already runs the gate with origin `structure`, quotes per dialect and tells the `database` applet's explorer (`schema.invalidated`). A separate origin would only relabel the console log.
3. **`siteCommand`'s box.** `name` is the Project's name, `program` its folder, `args` the command lines (each argv as one POSIX-quoted line, so the list is exact and unambiguous), at most 40. The approval is keyed by those, so it holds for every branch of the Project until the project file changes them. Main words it "{brand} will run these commands in branch checkouts of {name}. They come from the project file, which anyone who can change the repository can edit.", and lists the folder (`In:`) and the commands.
4. **The ledger's `site` owner** is the site's name while its record exists. Its rules are one-offs that end with the fetch, so a row is never "allowed" afterwards.
5. **Every worktree is detached** (`git worktree add --detach -- <path> <commit>`). A pull request, a remote branch and a local branch all run the same way, a branch checked out in the main checkout never blocks a run (`branchCheckedOut` is a warning), and no local branch is created or moved. The commit is the one the plan showed (a local branch: `refs/heads/<branch>` at plan time; a fetch: what `FETCH_HEAD` names right after the fetch, read under a per-repository lock so two fetches can't swap it).
6. **Fetch** happens when the request has a `remoteRef`, or when the branch isn't local: `git fetch --no-tags -- origin <ref>` (`<ref>` is `remoteRef`, else `refs/heads/<branch>`). Its host and port come from `git ls-remote --get-url origin` (after `insteadOf`); a one-off egress rule with source `{ kind: 'site', id }`, reason `git`, is noted with `noteUse` as `pg_dump` is. A `file:` or path remote reaches no network. `GIT_TERMINAL_PROMPT=0`, stdin ignored, own session: git never waits for a password.
7. **Paths (D5).** The repository's top level `T` (`git rev-parse --show-toplevel`); the worktree at `<parent of T>/<basename of T>.worktrees/<branch slug>`; the branch site's root is the worktree plus the main site's path inside `T` (a Laravel app in a monorepo's subfolder). `sites.worktreesFolder` (13.6's setting) isn't added yet: the default is the only place. A path that exists already is refused at plan time: {brand} never writes into a folder it didn't create.
8. **Names.** Branch slug: the site slug rule (`slugOf`). Database name (MySQL, MariaDB, Postgres): `<main database>_<branch slug>`, lowercased, characters outside `[a-z0-9_]` turned into `_`, cut to 63 characters with `_` and a 6-character SHA-256 suffix when cut. SQLite: `<branch site root>/database/database.sqlite`. Host name: `<branch slug>.<main slug>.localhost:8180` (the router is 13.9's; until then every plan carries `noRouter`, and the site's own URL is its loopback port).
9. **Which database.** From the main checkout's `.env` `DB_CONNECTION`: `sqlite`; `mysql` or `mariadb` (a linked `mysql` or `mariadb` connection); `pgsql` (a linked `postgres` connection). No `DB_CONNECTION`: no database step. Any other driver is refused at plan time, because the branch would share the main database. No linked connection of that engine: the plan carries `noConnection` and its database has `connectionId: null`; `apply` refuses it (`INVALID_INPUT`) rather than leave the branch pointing at a database nobody created. `copy` is SQLite only, and copies a main file only from inside the main checkout.
10. **The SQL.** The plan builds the statements itself (`CREATE DATABASE \`x\`` / `"x"`, and `DROP DATABASE …` for reset and remove) and asks the gate for its confirmation (`safety.confirmationFor`, origin `structure`, no connection needed). `apply` opens the connection, asks `structure.preview` for the same operation, fails the step if its statements differ from the plan's, and applies with the preview's token: the plan was the preview, so there is no second dialog. `planId` hashes the plan with the token blanked (a token is new on every issue).
11. **Typed text.** `approval.typedText` is set when `apply` needs `typed`: a dirty worktree's remove (the branch name, before `git worktree remove --force`), or a gate confirmation that `requireTypedName`s (the connection's name). A `typed` rung on the ladder is asked by `requireApproval`'s own prompt, as everywhere else.
12. **Order inside `apply`:** the kept plan (else `PREVIEW_REQUIRED` `missing`), rebuilt and compared (`mismatch`), `registerPreview` + `requireApproval` (`execute` for create, `destructive` for reset and remove), the typed text, the recipe's `siteCommand` box (a decline runs nothing), then the branch site record (create), the run in the background, `{ runId, siteId }`.
13. **Steps.** create: `fetch`?, `worktree`, `env`, `vendor`?, `nodeModules`?, `database`?, `migrate`?, `seed`?, `setup.<n>`…, `build.<n>`…, `start`. resetDatabase: `stop`, `database`, `migrate`?, `seed`?, `setup.<n>`…, `start`. remove: `stop`, `dropDatabase`, `removeWorktree`, `forget`. `migrate` and `seed` run for Laravel only; `seed` is left out with `noSeeder` when `database/seeders/DatabaseSeeder.php` is missing. `build` defaults to `{pm} run build` for a Vite project, and the branch site's `vite` process starts switched off.
14. **Dependencies (D9).** When the branch's lockfile is byte-identical to the main checkout's, `vendor/` (`node_modules/`) is cloned copy-on-write (`fs.cp` with `COPYFILE_FICLONE_FORCE`); where that fails the partial copy is removed and the installer runs (`composer install --no-interaction`; `npm ci`, `pnpm install --frozen-lockfile`, `yarn install --immutable`, `bun install --frozen-lockfile`). The plan shows the installer's argv and "reaches the network".
15. **`.env`** (§9.1 item 3): the main checkout's `.env`, else `.env.example`, rewritten line by line keeping comments and order: `APP_URL`, `DB_DATABASE`, `SESSION_DOMAIN` (removed), then the recipe's `branch.env`. Plan rows show only changed keys; secret-looking keys and URLs with a password are masked with no values. Values are quoted for phpdotenv where needed; a value with a newline is refused. The file is written `0600` with `O_EXCL` after removing whatever the branch committed there without following it, inside a folder that resolves inside the worktree: a branch can't redirect the core's writes with a committed link. The same rule guards the SQLite file and the dependency clones.
16. **The recipe** is the project file's `sites.branch` (`database`, `setup`, `build`, `env`), validated in the core: argv lists (no NUL, at most 64 tokens of 4,096 characters, no `-` in program position, programs `{php}`, `{pm}`, a bare name found on the site's `PATH`, or a relative path inside the worktree), at most 20 commands per list, `env` keys `[A-Z_][A-Z0-9_]*` that aren't secret-looking and single-line values. A bad section fails the plan with `INVALID_INPUT` naming the key. The rest of the `sites` section is 13.8's.
17. **Runs.** Each step's output goes to `<dataDir>/sites/<siteId>/logs/branch-run.log` (`0600`, a marker line per step); `progress.detail` is the core's own short reason (an exit code, a missing tool), never tool output, with URL credentials redacted. `branch.run` is saved at every step and broadcast (`sites.changed`) when the run starts and ends. A failed step leaves `branch.run` `failed` at that step and keeps the site, so its remove plan cleans up. `cancel` answers `NOT_FOUND` unless the caller's window applied the plan; it kills the running step's process tree and keeps what was done. When the applying window closes, its runs are cancelled, so a hung step can't hold the site (review of #164). Closing the core cancels every run and saves it `cancelled` at its step before the store closes; a run left `running` by a core that crashed reads `cancelled` at the next start. One run at a time per branch site.
18. **Starting the branch site** goes through the sites service's own start path (detection, ports, the supervisor) without a second `execute` approval: the plan's approval covered it. `sites.list` puts each branch site right after its main site.
19. **Remove** stops the site, drops the database only when the record says {brand} created it and its name differs from the main `.env`'s `DB_DATABASE` (else `skipped`, saying why), removes the worktree only when `git worktree list` registers it (`--force` only with the typed text a dirty worktree asks for), and forgets the record and its logs. The git branch is never deleted.
20. **Timeline and notifications.** A `branchRun` entry when a run starts (outcome null) and one when it ends (`ok`, `failed`, `cancelled`), `targetRef` the run id, `data` `{ runId, kind, branch, ref, sha, step }`. A notification when it ends, naming the failed step.
21. **Store:** `SiteRecordPatch` gains `branch` (the SQLite and memory stores write it). It is the one change outside `applets/sites/**`: a branch run must save where it is.
22. **The branch database is recorded only once it exists** (review of #164): a create run's site starts with `branch.database` null, and the `database` step records it after CREATE succeeds (or the SQLite file is written); a reset clears it once DROP succeeded and records it again after CREATE. A run that fails before, or a name that was taken already, leaves nothing for remove or reset to drop.
23. **git hardening** (review of #164): fetch with `--no-recurse-submodules`; `GIT_LFS_SKIP_SMUDGE=1` for every git command, so `worktree add` never downloads from a host a pull request's `.lfsconfig` names; lockfiles are compared through the no-follow read with a 32 MB cap; `{pm}` is the plan's package manager at run time.

## 3. WP 13.6 slice — contracts (`contracts/sites-run-branch`, 2.18.0)

- [ ] `packages/contracts/src/main.ts`: `use` gains `'siteCommand'`; comment.
- [ ] `packages/contracts/src/egress.ts`: `EgressSource` and its schema gain `{ kind: 'site'; id: string }`.
- [ ] `version.ts` 2.16.0 → 2.18.0 (#159 holds 2.17.0); `__tests__/schemas.test.ts`'s pin.
- [ ] Tests first: `__tests__/egress.test.ts` (the `site` source parses), `__tests__/catalog.test.ts` (`siteCommand` parses without `recipe`, refuses one with it).
- [ ] Main: `apps/desktop/src/main/confirm-program.ts` (`MESSAGES.siteCommand`; its detail lists `In:` and `Commands:`), `locales/en.json`, `test/confirm-program.test.ts` (tests first).
- [ ] App: `features/network/composables/ledger.ts` owner keys `site` and `siteGone`, `locales/en.json`, its test.
- [ ] Core: `egress/ledger.ts`'s `ownerOf` names a `site` source by the site's name; its test.
- [ ] This plan file.

## 4. WP 13.7 — core (`packages/core/src/applets/sites/**`)

### 4.1 Files

| File | Holds |
|---|---|
| `branches/names.ts` | branch slug, database name, worktree path, host name, site root inside the worktree |
| `branches/env.ts` | `.env` read (values only for the keys asked), rewrite keeping lines, plan rows with masking, phpdotenv quoting |
| `branches/recipe.ts` | the project file's `sites.branch` schema and parse |
| `branches/remote.ts` | a git remote URL → `{ host, port, protocol }` or null (local) |
| `branches/git.ts` | the git CLI: queries (execFile) and the long commands (through the step runner) |
| `branches/files.ts` | writes that stay inside the worktree: `.env`, the SQLite file, copy-on-write clones |
| `branches/plan.ts` | `buildPlan(request, deps)`: the contract's `BranchPlan` and the internal run spec; canonical hash |
| `branches/database.ts` | branch database statements per engine; create, drop, recreate through the structure service; SQLite file |
| `branches/runner.ts` | runs a spec's steps: progress, `branch.run`, cancel, failure, log file |
| `branches/service.ts` | `sites.branches.*`: kept plans, `apply`'s order (§2 item 12), runs by origin, timeline, notifications |
| `handlers/branches.ts` | the four handlers |
| `job.ts`, `plan-common.ts`, `create-plan.ts`, `site-plan.ts` | the job a plan carries and how it is shown and hashed; the parts the plans share; the create plan; the reset and remove plans (`plan.ts` picks one) |
| `steps.ts` | what each job step does: git, the worktree-confined writes, clone or install, the branch database, commands with the site's runtimes, the supervisor |
| `service.ts` | internal `launch` (start without a second approval), `forget` (shared with `sites.remove`), `view`, `context`, `changed`, the logs; branch sites ordered after their main site; runs left `running` by a crashed core read `cancelled` |
| `view.ts` | `siteTools` (the runtimes an argv needs, their folders first on PATH) and `findProgram`, shared by `launchPlan` and branch commands |

### 4.2 Tests (write first)

- [ ] `test/sites/branch-names.test.ts`: slugs; database names (sanitising, 63 characters, hash suffix, stable); worktree path; site root in a monorepo.
- [ ] `test/sites/branch-env.test.ts`: rewrite keeps comments, order, `export`, CRLF; sets, appends, removes; quoting (`$`, spaces, quotes, `#`); refuses newlines; rows mask secret keys and URLs with a password; multi-line values aren't mistaken for keys.
- [ ] `test/sites/branch-recipe.test.ts`: valid sections; each refusal (secret env key, `-` program, NUL, too many tokens or commands, unknown database mode).
- [ ] `test/sites/branch-remote.test.ts`: https, http, ssh://, scp-style, git://, ports, IPv6, file and paths (null), credentials never kept.
- [ ] `test/sites/branch-plan.test.ts` (fake git and files): create from a local branch (sha, no fetch), from a pull request (fetch, sha null, `fork`), SQLite / MySQL / Postgres / no database, `noConnection`, `noSeeder`, `branchCheckedOut`, `noRouter`, refused driver, refused existing path, refused second run of a branch; reset and remove (dirty → typed text, database created by {brand} or not); the hash ignores the gate's token and changes when the branch moves.
- [ ] `test/sites/branch-runner.test.ts` (fake steps, events, store): progress in order with `siteId`; a failure stops at its step, leaves `branch.run` failed and the site; cancel from another origin is `NOT_FOUND`; cancel kills the running step and finishes `cancelled`; skipped steps.
- [ ] `test/sites/branches.integration.test.ts`: a temp git repository with a plain PHP site and a SQLite `.env` → plan → apply → worktree, `.env` and database file exist, the site answers (needs PHP) → `get` finds it → remove leaves neither worktree nor record; a pull request fetched from a `file:` origin; with the Docker test environment, MySQL 8.4 and Postgres 18 through a linked saved connection: the branch database exists after apply and is gone after remove, the main database untouched.
- [ ] `test/contract/sites.contract.ts`: both branch cases lose `mockOnly` and run against the core too (the core's gets a repository whose origin has `refs/pull/7/head`).
- [ ] `e2e/specs/sites-branch.spec.ts`, written and left for the daily dev run: a repository with a plain PHP site and a SQLite `.env` → run feature-x through the core client → worktree, `.env`, SQLite file, the branch's page, listed under its main site → remove. The Run branch dialog, the `sites.runBranch` link and the router's host name are 13.12's and 13.9's, which extend it.

### 4.3 Done

- [ ] The unit tests above pass (`pnpm test:unit <file>`); the integration test passes where PHP and the Docker test environment exist; the full checks are left for the dev run.
- [ ] `designing-solid-dry` and `reviewing-for-security` on the diff; the security checklist answered with file:line in the PR.

## 5. Requirement coverage

| Requirement | Where |
|---|---|
| SITES-8 run branch | 13.7 plan, apply, runner; `get` for `review` |
| SITES-9 remove a branch site, reset its database | 13.7 remove and resetDatabase plans |
| D5, D6, D8, D9, D12 | §2 items 7, 13, 3 and 16, 14, 9 and 10 |

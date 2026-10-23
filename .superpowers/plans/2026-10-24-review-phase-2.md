# `review` Phase 2: daily use — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Write each task's tests first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** plan only. No code until the coordinator approves it.

**Goal:** `review` Phase 2 (design §2.2 and §6's Phase 2 table), so the applet is daily use for whoever tests a pull request:
- re-testing on new commits: what changed since the tested commit, which steps to re-test (their `paths`), results carried forward, and **Update** through `sites`;
- notifications when a tested pull request gets new commits, a new base, or is merged;
- evidence: screenshots per step, kept locally, with **Copy image** and **Export evidence**;
- preflight warnings before testing, and the recommended branch rules for an admin;
- the pull request's own `- [ ]` lines as steps;
- the deploy gate: the shared release-gate registry, `review`'s provider, `review.approvals.forCommit`, the `review.approvalFor` view and **Deploy this…**;
- suite integration: Home's *Pull requests to test*, the palette verb, and the `review.testPullRequest` deep link.

**Architecture:**
- **Contract:** one additive PR first (2.30.0, or the next free minor when it opens). It carries the Phase 2 mock and the contract cases too, as 14.1 did in Phase 1.
- **Core:** a groundwork PR (the GitHub client's new endpoints, the fake GitHub, the Phase 2 migration and store), then parallel PRs in `packages/core/src/applets/review/**`: re-test and base changes, the watcher, evidence, preflight; and the shared registry in `packages/core/src/gates/**`.
- **UI:** three PRs in the `pulls` feature (re-test, evidence, preflight), and a new `integration` feature (Home, the verb, the approval view), all against the mock.
- **Other lane:** `sites` gains a way to move a running branch site to a new head (PR 8), which **Update** needs (§1.2 item 1).

**Tech stack:**
- TypeScript, zod 4, Vue 3 with the `Common*` wrappers, Vitest, the contract harness, Playwright browser specs against the mock.
- No new dependency. Globs use Node's `path.posix.matchesGlob` (Electron 44 ships Node 24.21, checked on this machine). Image metadata is stripped by walking the file's own chunk structure, with no decoder (§3.4).

**Spec:**
- `docs/superpowers/specs/2026-10-20-review-applet-design.md`, all of it, with its coordinator approval and its "Coordinator note for Phase 2" (base changes);
- the deploy Phase 2 plan's §3.10 (what 15.8 needs) and `packages/contracts/src/gates.ts` (2.29.0);
- `.superpowers/plans/2026-10-20-review-phase-1.md` (its builder's choices still hold);
- `briefs/review-phase1-reviews.md`, for what reviews have already caught here.

## Global constraints

- **Writing names:**
  - Never write the product name or an applet's display name. Code uses `@suite/brand`. Text writes `{brand}` and `{applet.review}`.
  - Every user-facing string goes in the owning feature's `locales/en.json`.
- **UI:**
  - `Common*` wrappers only.
  - A `data-testid` on every interactive element. Phase 1's test ids stay as they are.
  - Text from GitHub renders as text nodes only, never `v-html`.
- **Contracts are frozen** in feature branches. Everything in §6 lands in PR 1.
- **GitHub:**
  - Every request goes through `AccountsApi.request`, so through the account's token and the egress gate's `fetch`. No new host, and no new egress rule.
  - Nothing is posted that the user didn't preview and press for. The watcher, the gate, preflight, Home, notifications and deep links only read.
  - {brand} never edits a pull request's description, never writes branch rules, and never uploads an image.
- **Untrusted input:**
  - Images and files from the user are parsed by the core, bounds-checked, and refused rather than repaired.
  - Text from GitHub (titles, bodies, checkbox lines, comments, check-run summaries, file names, branch names) is capped, checked against a schema, and escaped before it is posted again.
- **Secrets:** the token stays in the accounts service. No result, event, notification, link, file or log line carries it.
- **Checks and e2e:**
  - Workers run only the test files they write or change, and lint only their changed files.
  - e2e specs are written, never run, in a feature branch.
- **Each PR before it opens:**
  - the `designing-solid-dry` and `reviewing-for-security` skills on the diff;
  - §4's checklist rows answered with file:line;
  - a Conventional Commits title that lists the requirement ids (§9).

## Review focus

The inputs most likely to bite a user that no single task's happy path exercises. Each has a test in the PR that owns it.

1. **A pull request signed off against `release`, then retargeted to `main`.** The QA check still passes on `main`, because a check run belongs to a commit. The session blocks Approve, every step goes to re-test, and the gate says `stale` (`baseChanged`). The tester can withdraw the check with one previewed post. Owner: PR 3 (`base.test.ts`, `withdraw.test.ts`), PR 7 (`release-gate.test.ts`).
2. **A force-push between sessions.** The tested commit is no longer an ancestor, or GitHub has collected it (404). The comparison is `diverged` or `unknown`, so every step is re-tested, never carried. Owner: PR 3, `retest.test.ts`.
3. **A screenshot taken on a phone, or a crafted file:**
   - a JPEG with GPS in its EXIF;
   - a PNG with an `eXIf` or `iTXt` chunk;
   - an SVG renamed `.png`;
   - a PNG whose header claims 30,000 × 30,000 pixels;
   - a JPEG cut off half-way.

   The metadata is stripped, the SVG and the giant are refused, and the cut file is refused. Owner: PR 5, `sniff.test.ts` and `strip.test.ts`.
4. **A pull request body with checkbox lines:**
   - `- [ ] @acme/qa check <img src=x onerror=alert(1)>`;
   - a checkbox inside a fenced code block;
   - one inside a template's `<!-- … -->` comment.

   The first becomes a plain-text step, and its mention is neutralised when posted. The other two are skipped. Owner: PR 1 (`checkboxes.test.ts`), PR 3 (`markdown.test.ts`), PR 11 (component test).
5. **A check run named `QA` from another App, or a commit status `QA` from any collaborator while the team uses the App.** The gate counts neither. Owner: PR 7, `release-gate.test.ts`.
6. **The rate limit runs out while the watcher polls.** The watcher pauses that account until the reset. The gate answers `unknown`, and nothing retries in a loop. Owner: PR 4 (`watch.test.ts`), PR 7.
7. **A deep link to a pull request on a host the user has no account for.** It answers `ACCOUNT_REQUIRED`. No egress rule is added and nothing is written. Owner: PR 12, browser spec, and PR 13's e2e.

---

## 1. C4 re-check of the design against `dev` (df8477d2, 2.29.0)

### 1.1 What is already on `dev`

| Design item | On `dev` | Where |
|---|---|---|
| Phase 1 (14.1–14.7) | merged, with the review fixes of #145, #150 and #152 | `packages/{contracts,core,mock-core,app}/src/applets/review/**`, `packages/core/src/accounts/**`, `test/fake-github/**` |
| `review.submit` | named `review.submit.post` | Phase 1 plan, choice 2 (`methods.ts:129`). The design §3.6 still says `review.submit` |
| `ReviewTarget` site variant | `{ kind: 'site'; branch; siteId \| null }` | `sessions.ts:44`, Phase 1 choice 3. The design §3.6 still says `{ runId }` |
| The open-session index | `WHERE state <> 'superseded'` | `012-review.sql:30`, Phase 1 choice 7. The design §3.3 still says `where state = 'open'` |
| `paths` and `gates` in the project file | in the schema since 14.1 | `checklists.ts:88`, `:110`, `GATE_MODES` (`:26`) |
| `ReleaseGateRequest` / `ReleaseGateResult` | **yes, 2.29.0** (deploy's contract) | `packages/contracts/src/gates.ts`. `DeployPlan.gates` defaults to `[]` (`core/.../deploy/runs.ts:506`); `RUNG_SOURCES` has `gate`; `ApprovalRequest.atLeastFrom` exists |
| `packages/core/src/gates/` | **no** | 14.12 builds it (PR 7) |
| `review.approvalFor` | provisional, `{ branch }` only | `handoffs.ts:259-264` |
| `review.testPullRequest` | final, `link: true`, registered with `describe`; `palette: false`; no verb | `handoffs.ts:151`, `features/pulls/composables/commands.ts:22-32`. Deep links themselves work (`contracts/src/links.ts`, the shell's link sheet) |
| `deploy.deploy { ref? }` | final, `link: true` | `handoffs.ts:235-239` |
| `sites.resetBranchDatabase`, `database.openConnection` | registered by `sites` and `database` | `sites/.../commands.ts:348`, `database/.../connections/feature.ts:188` |
| **Reset to clean state**, **Open database** in the target menu | **no**, and no Phase 2 WP lists them | the design §3.4 item 4, §3.9 and §4.1 call them Phase 2. PR 9 builds them |
| `GitHubApi` Phase 2 calls | **no** | `github/api.ts:106` (`// Phase 2: compare(…), branchRules(…), commitPulls(…), checkRuns(…)`); the fake has none of their routes |
| `brand.json` `github` | only `appClientId` (empty) | `packages/brand/brand.json:34`, `brand/src/index.ts:116`. No `appId`, no `appSlug` |
| `REMOTE_FORBIDDEN.installUrl` | never set | `github/client.ts:163` sends `appNotInstalled` with no `installUrl`, because there is no `appSlug`. The empty state's **Install on GitHub** never shows |
| Posted text names the base | only for a file checklist ("from the team's project file on main") | `markdown.ts:75`. The check run has no machine-readable base |
| A notification from `review` | **no** | `runtimeInternals(services).notifications.post` exists (`core/src/notifications/service.ts`); `sites` uses it (`branches/report.ts:63`) |
| Sessions of closed pull requests | marked from a complete list and pruned after 90 days | `pulls.ts:23-69`, only while the renderer polls |
| A branch site at a new head | **refused** | `sites/branches/create-plan.ts:157-162`: "already runs as a branch site: reset its database or remove it". `BranchPlanRequest` has `create`, `resetDatabase` and `remove` only |
| Glob matching | no library; Node 24's `path.posix.matchesGlob` | checked under Electron 44 (Node 24.21): `**` and `{a,b}` work, with no warning |
| Clipboard images | `ctx.platform.clipboard.writeImage(Blob)` | charts (`charts/export/save.ts:103`). The CSP allows `img-src blob:` (`apps/desktop/src/shared/csp.ts:12`) |
| Folder grants | `pathGrantsOf(services).require(path, 'folder')` | `core/src/files/path-grants.ts`. It refuses paths inside the app's own folders (`appData`) |
| Home section orders | Projects 10, Databases 20, Recent activity 25, Servers 30, Sites 35, Deploys 40 | `shell/types.ts:303-337`, `deploy/features/deploys/feature.ts:42` |
| Palette verbs | `CommandDefinition.verb` with `argument` | `shell/types.ts:125-139`; `sites.verb.runBranch` is the model |
| Requirement ids for `review` | **none** | Phase 1's PRs listed WP numbers. `e2e/manual-checks.yaml` is keyed by requirement id, so §5.4's manual check isn't recorded |
| Store migrations | up to `016-deploy-servers.sql` | the next free number goes to PR 2 at merge (017 today; #284 adds none) |
| `CONTRACT_VERSION` | 2.29.0 | so PR 1 is 2.30.0, or the next free minor at merge. Its 02 §5 note is the next free label after §5.af |

### 1.2 What the design gets wrong, or leaves open, against GitHub and `dev`

1. **Update through `sites` can't run today.** `sites` refuses a second run of a branch that already has a site (table above). **Update** needs `sites` to move a running branch site to a new head: fetch, check out the new commit, install where lockfiles changed, migrate (never seed), build, restart, keeping the branch database.
   - The contract item is a `sites` name, so `sites` owns it (design preamble). PR 1 proposes `BranchPlanRequest { kind: 'update', siteId, pullRequest? }`. `sites.runBranch` stays the only hand-off: the Run branch dialog plans `update` when the branch already runs.
   - PR 8 builds it in `sites`' lane, with a `sites` worker (Q1).
   - Until PR 8 merges, **Update** still starts the new session. The target bar then says the site serves the old commit, as 14.7's served-commit check already does, and offers **Open in {applet.sites}**.
2. **The base change of the coordinator's note.** A check run belongs to a commit, so a sign-off on a PR aimed at a weaker base still passes after a retarget to `main`. The design records no base anywhere a machine can read. §3.2 records it, blocks Approve, and lets the tester withdraw the check. The gate treats a mismatch as `stale`.
3. **"Counting only this App's check runs (`app_id`)"** (§3.10). `brand.json` has no `appId`, and an organisation's own App (Enterprise) has a different one. A check run's `app` object carries `client_id` (§7, fact 1). The gate matches `app.client_id` to the signed-in account's client ID, and falls back to `brand.github.appId` when `client_id` is absent. With neither, it answers `unknown` (`noAppIdentity`).
4. **A check run alone doesn't prove who approved.** Any collaborator with write access who uses the App can create a check run under the App's name with any text. The gate's `approved` therefore also needs an APPROVED review on that commit, which GitHub attributes to a user (`GET /pulls/{n}/reviews`), and the summary names that reviewer (§3.7, Q2).
5. **Branch rules come from two places.** `GET /rules/branches/{branch}` returns rulesets only. Classic branch protection is readable without admin rights only through `GET /repos/{o}/{r}/branches/{branch}`: its `protected` flag and its required status checks, but not its review rules. Preflight reads both (§3.5).
6. **The compare endpoint returns every file's patch.** A large comparison can pass the accounts service's 10 MB answer cap (`accounts/http.ts:11`). It is called with `per_page=1`, which keeps the commit list short; files are listed on the first page anyway, at most 300. An answer that is too large, or 300 files, counts as `truncated`: every step is re-tested.
7. **Endpoints missing from the design's table (§3.2):**
   - `GET /repos/{o}/{r}/branches/{branch}`: classic protection (preflight), and a branch's head (the gate);
   - `GET /repos/{o}/{r}/pulls/{n}/reviews`: the gate's approver;
   - `GET /repos/{o}/{r}/commits/{sha}/statuses`: the gate in token mode;
   - `GET /search/issues?q=is:pr+is:open+review-requested:@me+archived:false`: Home across repositories;
   - `GET /repos/{o}/{r}/pulls/{n}` read for `merged` and `merge_commit_sha` (the watcher and the gate).
8. **Notifications need a background reader.** The design polls in the renderer only while the applet is on screen (§3.1), so a notification would never fire from another applet. A small core watcher reads the tested pull requests (§3.3).
9. **Home needs a cross-repository method.** No Phase 1 method lists pull requests across repositories. PR 1 adds `review.pulls.toTest`.
10. **Evidence layout.** Evidence follows a pull request's current session: Update and Start over supersede the session, and the screenshots must stay visible. They are stored flat (`<dataDir>/review/evidence/<evidenceId>.<ext>`) and move to the new session in the same transaction, each tagged with the commit it was taken on (§3.4).
11. **Retention has two clocks.** Sessions are pruned 90 days after their pull request closes (`pulls.ts:23`), and the design adds `review.evidence.retentionDays` (90) for evidence. Evidence goes after `retentionDays`. Sessions go after the longer of the two, so a session never outlives a setting the user chose (Q7).
12. **`appSlug` is needed for the install link.** Preflight's "The GitHub App isn't installed" needs `https://github.com/apps/<slug>/installations/new`. That waits for the maintainer's `brand.json` PR, which adds `appId` and `appSlug` (§7 of the design). Until then the warning shows without the link.
13. **The design gives the PR's checkboxes no rules.** It doesn't say what happens to ticked boxes, fenced code or template comments, or what the caps are. §3.6 fixes them.

### 1.3 Edits the coordinator applies to the spec files

Section numbers are the review design's unless named otherwise.

1. **§2.1 and §2.2:** add the requirement tables of this plan's §9 (REVIEW-1 to REVIEW-7 for Phase 1, REVIEW-8 to REVIEW-17 for Phase 2).
2. **§3.2, endpoints table:** add the rows of §1.2 item 7. Make the compare row `…/compare/{tested}...{head}?per_page=1`. Add under the table: "The gate identifies this App's check runs by `app.client_id` (the account's client ID), else `brand.github.appId`."
3. **§3.3, store:**
   - the unique index is `where state <> 'superseded'`;
   - `review_sessions` gains `current_base_ref`, `updated_from` (JSON), `notified_sha`, `notified_base` and `notified_merged`;
   - `review_evidence` becomes `(id, session_id → review_sessions(id) ON DELETE CASCADE, step_id, mime, bytes, width, height, commit_sha, sha256, created_at)`, with files at `<dataDir>/review/evidence/<id>.<ext>`;
   - "Submitted sessions are … removed 90 days after their pull request closes" becomes "removed `max(90, review.evidence.retentionDays)` days after".
4. **§3.5, posting:**
   - every posted text names the base ("Base: main");
   - the check run's summary ends with `<!-- suite:review-check v1 base=<JSON string> head=<sha> -->`, and a status description ends with `· base <ref>` when it fits;
   - add "Withdraw the QA check" (this plan's §3.2).
5. **§3.6:**
   - `ReviewTarget`'s site variant is `{ kind: 'site'; branch; siteId | null }`;
   - `review.submit` is `review.submit.post`;
   - replace the three Phase 2 rows with this plan's §6.
6. **§3.10:** replace the state list with this plan's §3.7. Add: "The gate checks the pull request that produced the deployed commit, not every pull request merged since the last deploy (Phase 3)."
7. **§3.14:** replace the screenshots bullet with this plan's §3.4.
8. **§4.1:**
   - Banners: *3 new commits since you tested 3f2a1c0 · 2 steps to re-test* with **Update**; *This pull request now targets release* with **Update** and **Withdraw the QA check…**;
   - Home's *Pull requests to test* has order 38;
   - the test ids of PRs 9–12.
9. **§5.3:** name the test files of this plan's PRs.
10. **§6, Phase 2 table:**
    - 14.8 folds in the mock and the contract cases;
    - 14.9–14.13 are split into this plan's PRs 2–13, with their lanes;
    - **Reset to clean state** and **Open database** go to PR 9;
    - `sites`' update of a branch site is PR 8, in `sites`' lane.
11. **§7:** add the facts of this plan's §8, Q14 to the maintainer's list.
12. **§8:** add RV11 (the approver comes from a review, Q2), RV12 (base changes, Q3), RV13 (evidence follows the current session, Q8) and RV14 (a core watcher, Q4).
13. **The "Coordinator note for Phase 2":** add "Resolved by the Phase 2 plan §3.2."
14. **02-contracts §5:** the next free label after §5.af, for 2.30.0. The coordinator writes it once PR 1 is open.
15. **The `sites` design §9:** add the `update` plan kind of §1.2 item 1, if Q1 is approved.

## 2. Builder's choices (where the design left a choice, or the code already answers)

1. **PR 1 carries the mock and the contract cases** (Phase 1 choice 1). Each case for a core that isn't built yet is `mockOnly: '<PR>'`, and the core PR that builds it drops the tag.
2. **PR 2 does the shared groundwork** in one place: the client's new calls, the fake GitHub's routes, and the one Phase 2 migration. The feature PRs then don't collide on `github/client.ts`, the fake, or migration numbers.
3. **PR 3 owns every change to the posted text** (`markdown.ts`): the base line and marker, carried and re-test marks, the *From the pull request* label, and the evidence counts. All their fields are in PR 1's contract, so PR 5 and PR 6 don't touch `markdown.ts`.
4. **Update is "Start over, carrying what still holds".** It supersedes the current session (as `restart` does), so the unique index and `PullSummary.lastSession` work unchanged. The old session keeps its submissions, and the sign-off history already reads across a pull request's sessions (`submit.ts:81-87`).
5. **Steps without `paths` are carried**, as the design says. When the comparison isn't a clean fast-forward with a complete file list, or the base changed, **every** step is re-tested (Q5).
6. **Glob matching** is `path.posix.matchesGlob`, wrapped in one function (`retest.ts`, `affectedSteps`) with a test that pins its semantics. A glob it throws on, and a glob starting with `!` (negation isn't supported), mark their step as re-test.
7. **The comparison is cached in memory** per account, repository and commit pair, at most 50, least recently used first. The comparison of two fixed commits never changes, so it needs no ETag.
8. **The PR's checkboxes are parsed by a pure helper in contracts** (`pullCheckboxes(body)`), so the core, the mock and the UI agree, as `parsePullText` does.
9. **The watcher's cadence is `review.refreshMinutes`.** At 0, lists refresh by hand and nothing polls in the background. No second setting.
10. **The watcher only reads.** It updates stored heads and bases and posts notifications. It never posts to GitHub, and never starts a session or a run.
11. **Withdrawing posts only the record** (a `failure` check run or commit status on the head the success was posted on). It posts no review and no comment, so it doesn't count as a sign-off: no timeline entry, and the verdict rules are unchanged.
12. **Evidence bytes travel as base64** in the RPC, as chart PNGs do (`paths.ts:33`). The renderer builds `blob:` URLs with the MIME type the core detected, never the file's own.
13. **Copy image always copies a PNG.** Chromium's clipboard writes `image/png` only, so the renderer converts JPEG and WebP with `createImageBitmap` and `OffscreenCanvas` first.
14. **Preflight is one method, read when a pull request opens.** It is cached per repository and base for 5 minutes, on top of the client's ETags. It never blocks testing, and the finish dialog's `noWriteAccess` and `ownPullRequest` warnings stay as they are.
15. **The gate's provider and `review.approvals.forCommit` share one function** (`approvals.ts`), so deploy's plan row and `review`'s approval view can't disagree.
16. **Providers are discovered by file** (`import.meta.glob('../applets/*/release-gate.ts', { eager: true })`), as handlers are (`server/handlers.ts:85-88`). A provider exports `defineReleaseGate({ id, mode(req, services), check(req, ctx) })`. `mode` is synchronous (it reads the project file), so a provider that times out still reports its mode.
17. **A new `integration` feature in the applet** (`packages/app/src/applets/review/features/integration/`) holds Home's section, the verb and the `review.approvalFor` view. It talks to `pulls` only through command ids and the core (03 §5), so it runs in parallel with the `pulls` PRs.
18. **Copy link and Deploy this… live in `pulls`:** Copy link in the session header, **Deploy this…** in the finish dialog's posted state. Each needs the session on screen.
19. **New browser spec files per PR** (`review-retest.spec.ts`, `review-evidence.spec.ts`, `review-preflight.spec.ts`, `review-integration.spec.ts`), so the UI PRs don't collide in `review.spec.ts`.

## 3. Design

### 3.1 Re-test on new commits (14.9, REVIEW-8)

**What the tester sees.** When the session's `headSha` differs from `testedSha`, the Phase 1 banner becomes:

> 3 new commits since you tested 3f2a1c0 · 2 steps to re-test  [Update] [Start over]

The text comes from `review.sessions.compare`. While the comparison loads, the banner shows Phase 1's text.

**`review.sessions.compare { sessionId }`** → `SessionComparison`:
- Calls `GET /repos/{o}/{r}/compare/{testedSha}...{headSha}?per_page=1`.
- Reads `status` (`ahead`, `behind`, `diverged`, `identical`), `ahead_by`, and each file's `filename` (and `previous_filename` for a rename: both count as changed).
- Takes at most `COMPARE_FILES_MAX` (300) files. Each path must be at most 1,024 characters with no control characters, or the comparison is `unknown`.
- `truncated` is true when there are 300 files.
- A 404 (the tested commit is gone after a force-push), an answer over the size cap, or a malformed answer gives `status: 'unknown'`. Other errors pass through (`RATE_LIMITED`, `AUTH_FAILED` …).
- `retest` lists the step ids `updateHead` would mark (below), so the banner's count is exactly what Update does.
- Cached as choice 7 says.

**Which steps are re-tested** (`affectedSteps(steps, comparison, baseChanged)`, in `retest.ts`):
- **Everything** when the base changed, or the comparison isn't `ahead`, or it is `truncated`.
- Otherwise, the steps whose `paths` match a changed file (choice 6), and the steps whose title changed at the new base (same id, new text).
- Steps without `paths` are carried (choice 5).

**`review.sessions.updateHead { sessionId }`** → the new `ReviewSession`:
1. `live(sessionId)`, the account, and the pull request as it is now (head H, base B, body).
2. If H equals `testedSha` and B equals `baseRef`: `INVALID_INPUT`, reason `headUnchanged`.
3. The comparison (cached, or fetched).
4. **The checklist again, from B** (RV4). The same choice: a file checklist by its id, the built-in one, or the ad-hoc one with its steps. A file checklist missing at B is `NOT_FOUND` ("Checklist smoke isn't on release: start over to choose another"); the UI offers **Start over**.
5. **The pull request's checkboxes again**, from the body (§3.6), if the old session had them.
6. **The tester's own steps**, copied.
7. **Results, by step id:**
   - an affected step: `result` null, `retest` true, and `previous { sha: old testedSha, result, note }`;
   - an unaffected step with a result: `result` and `note` carried, `retest` false, and `previous` set (the UI says "carried from 3f2a1c0");
   - a new step: unanswered.
8. **Store, in one transaction** (PR 2's store call):
   - the new row supersedes the old one;
   - `updatedFrom: { sessionId, sha, comparison: status }`;
   - the target and environment are copied;
   - the carried results are written;
   - the old session's evidence moves to the new one (§3.4).
9. It broadcasts `superseded` for the old session and `created` for the new one.

**Running the branch at H.** After Update, a `site` target still names `pr-<n>`. The served-commit check (14.7) sees the site serving the old commit and shows **Update the branch site**. That runs `sites.runBranch` with `pullRequest.headSha = H`. Once PR 8 has merged, `sites`' dialog plans `update`; until then it explains that the branch already runs. A `url` target is kept, and the banner reminds the tester to make sure the URL serves the new commit.

**Posted text** (PR 3):
- the table marks carried steps "(carried from 3f2a1c0)";
- the header says "Updated from 3f2a1c0: 2 of 7 steps tested again";
- the warning `carriedSteps` shows in the finish dialog.

What is posted stays exactly what was previewed (Phase 1's hash).

### 3.2 Base changes (14.9, REVIEW-9, the coordinator's note)

**Recording the base.** Every sign-off from PR 3 on:
- names the base in the review body, the summary comment and the check run summary ("Base: main");
- ends the check run summary with `<!-- suite:review-check v1 base="main" head="<sha>" -->`. The base is JSON-quoted, and the gate reads it with one strict regex (§3.7);
- ends a commit status's description with `· base main` when it fits GitHub's 140 characters. When it doesn't fit, nothing is added, and the gate treats the base as unknown.

**Tracking it.** `refreshHead` (and the watcher, §3.3) also stores the pull request's base as `currentBaseRef`.

**When `currentBaseRef` differs from `baseRef`:**
- **Banner:** "This pull request now targets release. You tested it against main." with **Update** (§3.1: B's checklist, every step re-tested) and, when there is something to withdraw, **Withdraw the QA check…**.
- **Verdict:** `verdictBlocks` gains `baseChanged` for Approve. Request changes and Comment only stay available. The finish dialog shows the warning `baseChanged`.
- **Notification:** "#128 now targets release: you signed it off for main" (§3.3).

**Withdrawing.** It is offered when the signed-in tester's latest posted sign-off on the pull request was an Approve whose record is on the current head:
- `review.withdraw.preview { sessionId }` → `{ previewHash, sha, record }`;
- the record is a `failure` check run named after the session's check, titled "Base changed: test again", with the summary "This was signed off for main at 3f2a1c0. The pull request now targets release, so test it again in {brand}." In token mode it is a `failure` commit status with the same context and a shortened description;
- `review.withdraw.post { sessionId, previewHash }` posts exactly that, or refuses `PREVIEW_REQUIRED` (`missing`, `expired`, `mismatch`), as sign-offs do;
- nothing to withdraw: `INVALID_INPUT`, reason `nothingToWithdraw`.

A `failure` blocks a required check, while `neutral` would pass. GitHub shows the newest check run of a name, so the withdrawal replaces the success.

**The gate** treats a recorded base that differs from the pull request's base as `stale` (`baseChanged`), whether or not anyone withdrew (§3.7).

### 3.3 The watcher and notifications (14.9, REVIEW-10)

`packages/core/src/applets/review/watch.ts`, started at core start (`start.ts`, one line after `projects.start()`) and stopped where the themes watcher closes. The timer is `unref()`'d.

**Each tick** (every `review.refreshMinutes` minutes; at 0, none; the first 60 s after start):
- **Watched:** at most `WATCH_MAX` (50) sessions that are open or submitted, whose pull request isn't closed, that changed in the last 30 days, and whose host has an account. They are grouped by repository.
- **Per repository:** one `github.pulls()` call. It is ETag-cached, so an unchanged list is a 304 and costs no rate limit.
- **Per watched session:**
  - **In the list:** a new head, base or title is stored through `sessions.changed`, so windows follow.
  - **A head that is neither `testedSha` nor `notified_sha`:** one comparison (cached), then a notification. Level `info`, title "#128 Add bulk refunds has new commits", body "3 new commits since you tested 3f2a1c0 · 2 steps to re-test". The link is `review.testPullRequest { pr: <url> }`, and the notification carries the session's `projectId` and `environmentKey`. `notified_sha` is set.
  - **A base that differs from `notified_base`:** "#128 now targets release: you signed it off for main". `notified_base` is set.
  - **Missing from a complete list** (fewer than 100, as `trackClosed` decides today): one `github.pull()`. If `merged`, a notification "#128 Add bulk refunds was merged · you tested 3f2a1c0", linked to `review.approvalFor { sha: <merge commit> }`; `notified_merged` is set. Either way `closedAt` is set, which starts the prune clock.
- **Rate limit:**
  - Before each repository, the watcher skips the account while its last seen `remaining` is under 500 and its reset is in the future. The client records the last `rateLimit` per account (PR 2).
  - A `RATE_LIMITED` error pauses the account until its `resetAt`.
  - Nothing retries within a tick.
- **Errors** are logged by code only, never with a URL or a body.

**Notification text** comes from GitHub (the title), so it goes through the notification service's clamp (200 and 1,000 characters, `notifications/service.ts:32-33`). It is plain text everywhere it shows, and never holds a token or a URL with a query.

**Home's list** reuses the watcher's data (§3.8).

### 3.4 Evidence (14.10, REVIEW-11, REVIEW-12)

**Adding** (`review.evidence.add { sessionId, stepId, data }`, data base64):
1. The session is live and the step exists. Fewer than `EVIDENCE_PER_SESSION_MAX` (50) items are on the session (`tooMany`).
2. Strict base64 decode. At most `EVIDENCE_MAX_BYTES` (10 MiB) decoded, else `tooLarge`.
3. **The type comes from the bytes, never from a name:** PNG (`89 50 4E 47 0D 0A 1A 0A`), JPEG (`FF D8 FF`), or WebP (`RIFF····WEBP`). Anything else is refused with `unsupportedImage`: SVG, GIF, HEIC, AVIF, TIFF, BMP, PDF, HTML.
4. **The whole container is walked, bounds-checked at every length field:**
   - PNG: IHDR first, chunk lengths within the file, IEND last;
   - JPEG: segments up to SOS, then the scan to EOI;
   - WebP: the RIFF size matches, and `VP8 `, `VP8L` or `VP8X` give the size.

   A truncated or inconsistent file is refused (`unsupportedImage`). Width and height must be at most 16,384 each and at most 40 megapixels (`tooManyPixels`), so the renderer never decodes a bomb.
5. **Metadata is stripped by dropping chunks** (no decode, no re-encode):
   - **PNG:** keep `IHDR`, `PLTE`, `IDAT`, `IEND`, `tRNS`, `cHRM`, `gAMA`, `iCCP`, `sBIT`, `sRGB`, `bKGD`, `pHYs`, and APNG's `acTL`, `fcTL` and `fdAT`. Drop `tEXt`, `zTXt`, `iTXt`, `eXIf`, `tIME` and every other ancillary chunk. An unknown critical chunk is refused.
   - **JPEG:** keep `APP0` (JFIF), `APP2` (ICC) and `APP14` (Adobe). Drop `APP1` (EXIF, XMP), the other `APPn` segments and `COM`.
   - **WebP:** drop the `EXIF` and `XMP ` chunks, and clear their flags in `VP8X`.
6. **Writing:** `sha256` is computed after stripping. The file goes to `<dataDir>/review/evidence/` (created with mode 0700) as `<id>.<ext>.part` (`wx`), then is renamed to `<id>.<ext>`. The row is inserted only then, and the file is unlinked if the insert fails. Ids are uuids, and extensions come from the detected type.
7. **Totals:** above `EVIDENCE_TOTAL_MAX_BYTES` (2 GiB) across all sessions, an add is refused with `storageFull` (Q6).
8. **The row:** `{ id, sessionId, stepId, mime, bytes, width, height, sha: the session's testedSha, createdAt }`.

**Reading:**
- `review.evidence.list { sessionId }` lists the metadata (at most 50).
- `review.evidence.get { evidenceId }` returns the metadata and the bytes as base64.
- `ReviewStep.evidence` is each step's count.

**Removing:**
- `review.evidence.remove { evidenceId }` deletes the row, then the file.
- Deleting a session (its UI confirmation names the count) cascades the rows. A sweep then deletes files that have no row, and `.part` files. The sweep also runs at core start, where it drops rows whose file is gone.

**Following the session:** Start over and Update move every evidence row to the new session in the store transaction that supersedes the old one. Each item keeps its `sha`, and the UI labels items from an older commit ("from 3f2a1c0").

**Retention:**
- Evidence of sessions whose pull request closed more than `review.evidence.retentionDays` (90; 7–365) days ago is deleted when the watcher ticks and at core start.
- Session rows go after `max(90, retentionDays)` days (§1.2 item 11).

**Export** (`review.evidence.export { sessionId, path }`):
- `path` must be a folder grant: `pathGrantsOf(services).require(path, 'folder')`, so the user chose it in main's folder dialog within the last hour.
- The core makes `<path>/<owner>-<name>-<number>-<sha7>/`. If that exists, it adds `-2` … `-20`, and never writes into an existing folder.
- It writes the images as `<nn>-<stepId>.<ext>` and a `report.md`: the checklist table, notes, which images belong to which step, the commit, base, target, tester, OS and browser. The report uses the same escaping as posted text (`markdown.ts`).
- Each file is written atomically. It returns `{ folder, files }`.
- No file name comes from the user or from GitHub: owner, name and step ids are already validated patterns.

**Posted text** (PR 3): per step, "2 screenshots kept by @ana" in the check run and the comment. Nothing is uploaded (RV6).

**UI** (PR 10):
- **Paste:** an image on the clipboard pastes onto the focused step row (not into a note field).
- **Drop:** onto a step row.
- **Pick:** **Add screenshot…** opens a hidden `<input type="file" accept="image/png,image/jpeg,image/webp">`.
- The renderer reads the `File`, checks size and type first for quick feedback, and sends base64. The core decides.
- Thumbnails on the row (`<img>` from `blob:` URLs) open the viewer: a dialog with the image, "2 of 3 · Refund two orders at once · from 3f2a1c0 · 1440 × 900 · 412 KB", ←/→, **Copy image**, **Delete** (with a confirmation). Blob URLs are revoked on close.
- **Export evidence…** in the session toolbar's menu opens main's folder dialog with `grant`, then calls `review.evidence.export`. A toast names the folder.

### 3.5 Preflight (14.11, REVIEW-13)

**`review.preflight { repository, number, check? }`** → `PullPreflight`, read when a pull request opens. It is cached for 5 minutes per repository and base, on top of the ETags.

**What it reads:**
- `GET /repos/{o}/{r}`: `permissions.push` and `permissions.admin`, already cached;
- the pull request: `mine` and the base;
- the account's sign-in kind;
- `GET /repos/{o}/{r}/rules/branches/{base}` (rulesets): a `pull_request` rule's `required_approving_review_count` and `dismiss_stale_reviews_on_push`, and a `required_status_checks` rule's checks `{ context, integration_id }`;
- `GET /repos/{o}/{r}/branches/{base}` (classic protection, readable without admin): `protected`, and `protection.required_status_checks` with its `checks[] { context, app_id }` or `contexts`.

A read that fails with `REMOTE_FORBIDDEN` or `NOT_FOUND` leaves its part unknown. Preflight never fails the panel.

**Warnings** (`PreflightWarning`), each shown as a banner on the pull request panel:

| Code | When | Text |
|---|---|---|
| `noWriteAccess` | `canPush` is false | "Your approval won't count: you don't have write access to acme/shop" |
| `ownPullRequest` | `mine` | "You opened this pull request: you can post results but not approve" |
| `appNotInstalled` | App sign-in and the repository read answered `appNotInstalled` | "The GitHub App isn't installed on acme/shop", with **Install on GitHub** once `appSlug` exists |
| `advisoryOnly` | both sources read, and neither requires the check | "acme/shop doesn't require the QA check on main: your sign-off is a record only" |
| `reviewsNotRequired` | rulesets read, no `pull_request` rule, and classic protection off | "main doesn't require an approving review" |
| `statusNotAccepted` | token mode, and the required check is pinned to an app | "main requires QA from a GitHub App: a token posts a commit status, which won't count" |
| `checkNameDiffers` | a required context exists, but it isn't the check this checklist posts | "main requires QA, but this checklist posts Design" |

**Recommended branch rules** (`recommendedRuleset`, only when `permissions.admin` is true):
- JSON text in the shape of GitHub's ruleset import, targeting the base branch:
  - `pull_request` with one approval and `dismiss_stale_reviews_on_push: true`;
  - `required_status_checks` with `{ context: <check>, integration_id: <appId> }`, the `integration_id` only when known.
- A dialog shows it as text, with **Copy** and **Open rules on GitHub** (`https://<host>/<o>/<r>/settings/rules`, opened through `openExternal`).
- {brand} never writes it: the App has no Administration permission, and shouldn't.

### 3.6 The pull request's checkboxes (14.11, REVIEW-14)

**`pullCheckboxes(body): string[]`** (contracts, pure):
- Lines matching `^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\][ \t]+(\S.*)$`.
- Skipped: lines inside fenced code blocks (opened by three or more backticks or tildes, as CommonMark has them), and lines inside HTML comments (`<!-- … -->`, where PR templates keep their instructions).
- Each title is trimmed, with whitespace runs collapsed and control characters removed, cut to 200 characters with "…". Empty titles are skipped, exact repeats are dropped, and at most `PULL_CHECKBOXES_MAX` (50) are kept.
- Ticked boxes count the same as empty ones: the author's tick isn't a test result.

**In a session:**
- `PullDetail.checkboxes` lists them, so the panel can say "From the pull request (3)".
- `review.sessions.start` gains `pullSteps?: boolean` (default true).
- The steps come after the checklist's and before the tester's own. Ids are `pr-<slug>` (`uniqueStepId`), with `fromPullRequest: true`, `addedByTester: false` and no `paths`.
- Approve still needs every step answered, these included.
- **Posted** under "From the pull request". Their text came from the repository, so `@` gets the zero-width non-joiner, and tables and HTML are escaped (Phase 1's rules).
- {brand} never ticks the box on GitHub, and never edits the description.

### 3.7 The deploy gate (14.12, REVIEW-15)

**What "approved for this commit" means.** For a deployed commit D in the Project's repository:
1. **Which pull request:** `GET /commits/D/pulls`. P is:
   - a merged pull request whose `merge_commit_sha` is D; else
   - one whose head is D; else
   - when D is inside a pull request but is neither its head nor its merge, the first one returned, which gives `stale` (`intermediateCommit`).

   No pull request: `none`.
2. **Its final head:** H is P's head (for a merged one, its head at merge).
3. **Its record on H:**
   - App sign-in: the newest completed check run named after the section's `check` on H, from this App (`app.client_id`, §1.2 item 3);
   - token sign-in: the newest commit status with that context on H (`GET /commits/H/statuses`).

   The recorded base comes from the summary's marker, or the status's `· base` suffix, else null.
4. **Its approver:** P's newest review per user (`GET /pulls/{n}/reviews`). The approver is a user whose newest review is `APPROVED` on `commit_id` H and who isn't P's author.
5. **The state:**

| State | When | Reason |
|---|---|---|
| `approved` | the record is `success`, the recorded base equals P's base (or is unknown in token mode, said in the summary), there is an approver, and D is H or P's merge | — |
| `stale` | the record is `success`, but the recorded base isn't P's base | `baseChanged` |
| `stale` | no `success` record on H, but an APPROVED review on an older commit of P | `headMoved` |
| `stale` | D is inside P but isn't H or its merge | `intermediateCommit` |
| `changesRequested` | the newest record on H is `failure` | — |
| `pending` | `success` but no approver (a dismissed review, or a record made outside {brand}) | `noApproval` |
| `pending` | no record on H (open, or merged without a sign-off) | — |
| `none` | no pull request contains D | — |
| `unknown` | not signed in, unreachable, rate-limited, App not installed, no App identity, no repository, or the 10 s timeout | `notSignedIn`, `unreachable`, `rateLimited`, `notInstalled`, `noAppIdentity`, `noRepository`, `timeout` |

**Stale approvals after a push** are `stale` (`headMoved`). **Retargets** are `stale` (`baseChanged`). **Overrides with a reason** are deploy's: when a `required` result isn't `approved`, 15.8 raises the rung to `typed` (`atLeastFrom: 'gate'`), asks for `overrideReason` (1–500 characters), and records every result with `overridden` and `reason` in the deploy's timeline `data.gates`. `review` stores nothing about overrides, and nothing reaches GitHub.

**The mode** (`mode(req)`, synchronous):
- the Project's file `review.gates[environmentKey]` (read as `repository.ts` reads `review.repository`);
- without an entry: `advisory` for an environment tagged `production`, otherwise `off`;
- `off` returns no result. Unknown keys are ignored.

**The summary** is one line, at most 500 characters: "QA: approved by @ana on 3f2a1c0 (#128, base main), 2 h ago", "QA: #128 has new commits since @ana's approval", "QA: not signed in to github.com". `data` holds `{ repository: 'acme/shop', sha, pull, check, approvedBy, reason }`, well under 4 KiB, with no secret-looking key. `link` is a deep link to `review.approvalFor { sha: D }` with the Project.

**The registry** (`packages/core/src/gates/`):

```ts
export interface ReleaseGateProvider {
  id: string; // ReleaseGateResult.gate
  mode(req: ReleaseGateRequest, services: CoreServices): ReleaseGateMode | null; // null: off for this environment
  check(req: ReleaseGateRequest, ctx: { services: CoreServices; mode: ReleaseGateMode; signal: AbortSignal }): Promise<ReleaseGateResult>;
}
export const defineReleaseGate = (provider: ReleaseGateProvider): ReleaseGateProvider => provider;
export function releaseGates(services: CoreServices): {
  check(req: ReleaseGateRequest, signal: AbortSignal): Promise<ReleaseGateResult[]>;
};
```

- Every provider runs in parallel with `AbortSignal.any([signal, AbortSignal.timeout(10_000)])`.
- A timeout gives `{ state: 'unknown', summary: '<id>: no answer in 10 s' }` with the provider's mode.
- A throw gives `unknown`, logged by code.
- A result that fails `ReleaseGateResultSchema` gives `unknown` ("answered malformed").
- Results are sorted by `gate`. With no provider, the answer is `[]`.
- `gates/` imports no applet. The glob is the only link, as for handlers.

**`review.approvals.forCommit`** (`{ projectId? | repository?, sha? | branch?, environmentKey? }`):
- returns the `ApprovalStatus` that the provider's result is built from (choice 15);
- a branch resolves to its head through `GET /branches/{branch}`;
- `mode` is filled in only with `projectId` and `environmentKey`.

**Every read is a GET** with an ETag. Deploy's plan and its approve call it twice in a few minutes, and the second call is 304s.

**Deploy this…** (PR 11): after an Approve is posted, with a Project active and `deploy.deploy` registered, the finish dialog offers **Deploy this…** → `deploy.deploy { ref: <tested sha> }`. `deploy`'s sheet asks for everything else. It never deploys on arrival.

### 3.8 Suite integration (14.13, REVIEW-16, REVIEW-17)

**Home: *Pull requests to test*** (section `review-to-test`, order 38, between Sites and Deploys):
- **`review.pulls.toTest {}`** → `{ items: PullToTest[] (≤ 20), truncated, unreachable: string[] (hosts) }`.
- **Review requested:** per account, one `GET /search/issues?q=is:pr+is:open+review-requested:@me+archived:false&sort=updated&per_page=20`, ETag-cached. Search has its own rate limit (30 a minute), and the section refreshes at most once a minute.
- **Tested pull requests** from the store: `newCommits`, `baseChanged`, or `testing` (open, unanswered steps).
- Ordered by reason (new commits and base changes first, then requests, then testing), then by update time.
- **Rows:** `owner/name #128 Title`, the reason pill and the age. A row runs `review.testPullRequest { pr: <url> }`, and the section's link opens the applet.
- **Hidden** when there are no accounts. **Empty** with no items ("Nothing waiting for you to test.").
- It refetches on `review.sessions.changed` and `accounts.changed`, throttled to once a minute.

**The palette verb** (`review.test`, phrase "test", with an argument):
- "test pr 128", "test #128", "test 128" or a pull request's URL → `review.testPullRequest { pr }` with the Project;
- "test feature/refunds" → the Project's repository's open pull requests (`review.pulls.list all`), the one whose head ref is that branch. None is a toast ("No open pull request from feature/refunds"). Several (forks) means the newest, with a toast naming the others.
- Like every verb, it needs an active Project. Without a repository for the Project it says so.

**The deep link:**
- `review.testPullRequest` is already on the allowlist with its sheet. PR 12 adds the browser cases, and PR 13 the e2e: from a link, the panel opens, and nothing is started or written.
- **Copy link** (`review.session.copyLink`, PR 11) in the session header builds `<executableName>://review/testPullRequest?p=<base64url { pr: <url> }>`, with `project` when the session has a Project, through `contracts/src/links.ts`.

**`review.approvalFor { branch?, sha? }`** (PR 12): a dialog with the `ApprovalStatus`:
- the state pill, the summary, the pull request with its base and head, the record and the approver with links (`openExternal`, the account's host only);
- **Test this pull request** → `review.testPullRequest`.

Deploy's plan row (15.8) and the merge notification open it.

### 3.9 GitHub use, in one place

**Endpoints** (all GET unless named; all through `AccountsApi.request`, the account's host only, ETag-cached where the answer can repeat):

| Use | Endpoint | PR | Calls |
|---|---|---|---|
| Changed files | `/repos/{o}/{r}/compare/{a}...{b}?per_page=1` | 3 | once per commit pair, cached in memory |
| Merged state | `/repos/{o}/{r}/pulls/{n}` (`merged`, `merge_commit_sha`, `state`) | 2, 4 | once when a tested pull request leaves the open list |
| Rulesets | `/repos/{o}/{r}/rules/branches/{b}` | 6 | per pull request open, cached 5 min |
| Classic protection, a branch's head | `/repos/{o}/{r}/branches/{b}` | 6, 7 | same |
| Pull requests of a commit | `/repos/{o}/{r}/commits/{sha}/pulls` | 7 | per gate check |
| Check runs | `/repos/{o}/{r}/commits/{sha}/check-runs?check_name=<c>&filter=latest` | 7 | per gate check |
| Statuses (token mode) | `/repos/{o}/{r}/commits/{sha}/statuses` | 7 | per gate check |
| Reviews | `/repos/{o}/{r}/pulls/{n}/reviews?per_page=100` | 7 | per gate check |
| Requested from me, everywhere | `/search/issues?q=is:pr+is:open+review-requested:@me+archived:false` | 4 | per Home refresh, at most once a minute |
| **POST** withdraw | `/repos/{o}/{r}/check-runs`, or `/statuses/{sha}` | 3 | only on the tester's press, after its preview |

**Rate limits.** User tokens get 5,000 requests an hour (Enterprise Cloud 15,000). Search gets 30 a minute.
- A 304 costs nothing, so every repeated read sends `If-None-Match`.
- The watcher keeps 500 in reserve and pauses on `RATE_LIMITED` (§3.3).
- The gate answers `unknown` when limited and never waits.
- The client records each account's last `rateLimit` (PR 2), which the watcher reads.
- GitHub's secondary limits (403 or 429 with `retry-after`) already map to `RATE_LIMITED` (`accounts/http.ts:129-147`).

**What is written to GitHub, and when the user confirms it:**
- **A sign-off:** as in Phase 1 (review, summary comment, check run or status), after the preview, on the user's press of **Post**. Phase 2 only adds text to it: the base, carried marks, PR checkbox steps and evidence counts.
- **A withdrawal** (§3.2): one check run or status, after its own preview, on the press of **Withdraw**.
- **Nothing else, ever:** not on Update, not from the watcher, the gate, preflight, Home, a notification or a deep link. No description edits, no rulesets, no images.

## 4. Security

### 4.1 The checklist, per PR

Rows are `reviewing-for-security`'s. "—" means the row's trigger isn't in the PR.

| PR | 1 IPC | 2 Window | 3 URL | 4 HTML | 5 SQL | 6 Shell | 7 Paths | 8 Untrusted input | 9 Secrets | 10 Deps |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 Contract | — | — | — | — | — | — | `export.path` is `LocalAbsolutePathSchema` | every new schema caps strings, lists and base64 length; `pullCheckboxes` bounded and tested against fences, comments and controls; `ApprovalStatus` URLs `.max()` | no new method takes or returns a token; a test that no `review.*` params schema has a secret-named key | — |
| 2 Client, fake, store | — | — | — | — | the store's SQL is static, values bound (`better-sqlite3`) | — | — | each new answer read defensively (`json.ts`): ids, SHAs (`GitShaSchema`), refs (`isRefName`), logins, file paths (≤ 1,024, no controls), `html_url` on the account's host (`hostPage`); compare over 10 MB is `unknown` | the fake's tokens are fixtures; the rate-limit record holds numbers only | — |
| 3 Re-test, base, text | — | — | — | posted Markdown escaped (Phase 1's `markdown.ts` rules) for checkbox titles and carried notes; the marker's base JSON-quoted | — | — | — | the marker parsed by one anchored regex; base refs `isRefName`; globs through `matchesGlob` only, with throwing ones counted as re-test | withdraw posts no token or URL text | — |
| 4 Watcher | — | — | the notification link is a deep link built by `links.ts`, never a GitHub URL | — | — | — | — | titles clamped, plain text | logs codes only | — |
| 5 Evidence | — | — | — | — | — | — | evidence paths built from uuids in a fixed folder; export through a `folder` grant, sub-folder names from validated parts, `mkdir` without `recursive` for the leaf, never overwriting | magic bytes, a full bounds-checked walk, dimension caps, an unknown critical chunk refused, metadata dropped | screenshots may show customer data: stored 0700, never uploaded, never logged, exported only to a chosen folder | — |
| 6 Preflight | — | — | `rulesUrl` built from the account's host and validated owner and name | — | — | — | — | rules answers read defensively; unknown rule types ignored | — | — |
| 7 Gate | — | — | `link` a deep link | — | — | — | — | counts only this App's check runs; approver from a review; summary one line, ≤ 500; `data` ≤ 4 KiB with no secret keys (schema) | — | — |
| 8 `sites` update | — | — | — | — | the branch database is kept; migrate through `sites`' existing path | `git fetch` and `git checkout --detach <sha>` as argv after `--`, the SHA checked as a SHA; recipe commands through "Run a program?" as for create | the worktree from the site record, checked inside the worktrees root | the new head equals the reviewed `headSha`, else refused | `.env` untouched (secrets stay withheld for an untrusted run) | — |
| 9 UI re-test | — | — | Open site and links through `openExternal` | text nodes only | — | — | — | titles and notes from GitHub as text | — | — |
| 10 UI evidence | — | — | — | `<img>` from `blob:` URLs only, MIME from the core; no SVG | — | — | — | the file input accepts three types; the core re-checks | images never stored in Pinia beyond the open viewer; blob URLs revoked | — |
| 11 UI preflight | — | — | **Open rules on GitHub** through `openExternal` (https, the account's host) | the ruleset text in a `<pre>` as text | — | — | — | checkbox steps as text | Copy link carries the PR URL only | — |
| 12 UI integration | — | — | Home rows run commands, never open URLs | text nodes | — | — | — | the verb's argument through `parsePullText` or `isRefName` | — | — |
| 13 e2e, docs | — | — | — | — | — | — | — | — | — | — |

### 4.2 The brief's four

- **Images and files from users are untrusted** (PR 5, PR 10):
  - the type comes from the magic bytes and a full walk of the container, never the name or the browser's MIME;
  - a size cap, a pixel cap, and refusal of anything else, SVG included;
  - metadata (EXIF GPS, XMP, text chunks) is dropped before the file is stored;
  - the renderer shows only `blob:` URLs of a type the core detected, in `<img>`, which runs no script;
  - names on disk come from uuids, and export names from validated parts;
  - export writes only into a folder the user just chose, and never over an existing one.
- **Text from GitHub is untrusted** (PRs 2, 3, 4, 6, 7, 9, 11, 12):
  - every field is read defensively and capped;
  - refs pass `isRefName`, SHAs `GitShaSchema`, logins `LOGIN_MAX`, and paths are length- and control-checked;
  - titles, bodies, checkbox lines and file names render as text nodes, never HTML;
  - text from the repository is escaped and its mentions neutralised before it is posted again;
  - the gate parses a check-run summary only for its marker, with an anchored regex, and never shows it;
  - comments are read only to find the tester's own marked one (Phase 1).
- **The token never reaches the renderer** (all):
  - every call goes through `AccountsApi.request`;
  - no new method takes or returns a token, and the PR 1 test fails if a params schema grows a secret-named key;
  - errors keep Phase 1's mapping (host, status, GitHub's message, never a URL or header);
  - the watcher and the gate log codes only;
  - notifications and deep links carry a PR URL at most.
- **A deep link never writes to GitHub** (PR 12, PR 13):
  - `review.testPullRequest` and `review.approvalFor` open a view and read;
  - neither starts a session, a run or a post, and the link sheet still asks first;
  - a link to a host without an account answers `ACCOUNT_REQUIRED` and adds no egress rule (review focus 7);
  - a browser test checks that following each link leaves the mock's post log empty, and the e2e checks that the fake GitHub received no POST or PATCH.

## 5. The maintainer's open direction: handing work to designers and QA without staging

**The idea:** a developer hands finished work to a designer, QA or a stakeholder, who runs it without a staging deploy, perhaps as an image they run.

**What it leaves untouched:**
- **14.10 evidence**, **14.11 preflight and checkboxes**, and the **sign-off itself**. However the build reaches the tester, they still work a checklist and sign off a commit on GitHub.
- **14.12 the gate.** It reads GitHub by commit. An image built from a commit is approved or not by that commit.
- **The store and the posted text.** The target is already a tagged union (`none`, `url`, `site`), and the posted text names the target kind.

**What it might reshape:**
- **14.9's Update.** It depends on the target: re-run the branch site (`site`), remind about the URL (`url`), or, with images, fetch the image built for the new head. PR 3 keeps Update target-agnostic: it never assumes `site`.
- **14.13's hand-off.** `review.testPullRequest` is already the developer-to-tester link (with Copy link). An image flow may want the link to say where to run it. That would be an optional payload field, which is additive.
- **`ReviewTarget`** would gain `{ kind: 'image', digest, siteId }`, a new variant and so additive. No Phase 2 code switches over the kinds without a default branch.

**Options:**
1. **CI builds an image per pull request head, and {brand} runs it** (recommended). The team adds a workflow ({brand} can ship a template) that builds an OCI image for each head and pushes it to the repository's container registry. It records the digest on the commit (a commit status or a deployment), next to the QA check. The tester's {brand} finds the image for the tested commit by digest and runs it through `sites`' container runtime, with a throwaway database the image seeds, at `pr-128.<project>.localhost`.
   - **For:** no staging and no {brand} service. Provenance stays on GitHub (built by CI from that commit). The developer's `.env` never goes into it. The tester needs only Docker or Podman, not PHP and Composer.
   - **Against:** the team needs CI. Pulling a private image may need a registry token beyond the App's permissions (to verify). It adds the registry host to the egress list (configured-only).
2. **The developer exports an image** ({brand} builds one from the running branch site and saves a `.tar`), and shares it themselves; the tester imports it in {brand}.
   - **For:** no CI.
   - **Against:** large files outside GitHub, provenance only by a digest the developer posts, and a real risk of baking the developer's `.env` or data into the image.

**Recommendation:** option 1, as a Phase 3 spec shared by `sites` (the runtime) and `review` (finding and pinning the image). Phase 2 needs nothing for it beyond the three seams above. Q15 asks the maintainer to confirm the direction.

## 6. Contract items (PR 1, 2.30.0)

All additive. Defaults keep stored rows, old sessions' step JSON and old project files parsing. Files are `packages/contracts/src/applets/review/*` unless named.

### 6.1 Sessions (`sessions.ts`, `methods.ts`)

**`ReviewStep` gains:**
- `fromPullRequest: boolean` (default false);
- `retest: boolean` (default false);
- `previous: { sha: GitSha; result: StepResult; note: string } | null` (default null);
- `evidence: number` (default 0).

**`ReviewSession` gains:**
- `currentBaseRef: GitRefName` (defaults to `baseRef` in the core's view);
- `updatedFrom: { sessionId: string; sha: GitSha; comparison: ComparisonStatus } | null` (default null).

**Verdicts and warnings:**
- `VerdictBlock` += `baseChanged` (Approve only);
- `SUBMIT_WARNINGS` += `baseChanged`, `carriedSteps`.

**Methods:**

| Method | Params → result |
|---|---|
| `review.sessions.start` | gains `pullSteps?: boolean` (default true) |
| `review.sessions.compare` | `{ sessionId }` → `SessionComparison { testedSha, headSha, status: 'ahead' \| 'behind' \| 'diverged' \| 'identical' \| 'unknown', aheadBy: number \| null, files: string[] (≤ 300, each ≤ 1,024), truncated, baseChanged, retest: string[] }` |
| `review.sessions.updateHead` | `{ sessionId }` → `ReviewSession`. INVALID_INPUT `superseded`, `headUnchanged`; NOT_FOUND for a checklist gone from the base |
| `review.withdraw.preview` | `{ sessionId }` → `{ previewHash, sha, record: SubmitRecord }` (a `failure` check run, or a `failure` status). INVALID_INPUT `nothingToWithdraw` |
| `review.withdraw.post` | `{ sessionId, previewHash }` → `{ record: { kind: 'checkRun' \| 'status', id, url \| null } }`. PREVIEW_REQUIRED as for sign-offs |

**Exports:** `COMPARE_FILES_MAX`, `COMPARISON_STATUSES`.

### 6.2 Pull requests (`pulls.ts`, new `checkboxes.ts`)

- `PullDetail.checkboxes: string[]` (≤ 50, default `[]`).
- `pullCheckboxes(body)` and `PULL_CHECKBOXES_MAX` (§3.6).
- `review.pulls.toTest` `{}` → `{ items: PullToTest[] (≤ 20), truncated, unreachable: AccountHost[] (≤ 16) }`, where `PullToTest` is `{ repository, number, title (≤ PULL_TITLE_MAX), url (≤ URL_MAX), reason: 'newCommits' | 'baseChanged' | 'requested' | 'testing', updatedAt, testedSha | null, headSha | null }`.

### 6.3 Evidence (new `evidence.ts`)

**Constants:**
- `EVIDENCE_MIMES = ['image/png', 'image/jpeg', 'image/webp']`;
- `EVIDENCE_MAX_BYTES` 10 MiB, `EVIDENCE_PER_SESSION_MAX` 50, `EVIDENCE_TOTAL_MAX_BYTES` 2 GiB;
- `EVIDENCE_MAX_SIDE` 16,384, `EVIDENCE_MAX_PIXELS` 40,000,000;
- `EVIDENCE_REASONS = ['unsupportedImage', 'tooLarge', 'tooManyPixels', 'tooMany', 'storageFull']`, as `data.reason` of INVALID_INPUT.

**Type:** `ReviewEvidence { id, sessionId, stepId, mime, bytes, width, height, sha (the commit it was taken on), createdAt }`.

| Method | Params → result |
|---|---|
| `review.evidence.add` | `{ sessionId, stepId, data: base64 (≤ 4 × ⌈EVIDENCE_MAX_BYTES / 3⌉ characters) }` → `ReviewEvidence` |
| `review.evidence.list` | `{ sessionId }` → `ReviewEvidence[]` (≤ 50) |
| `review.evidence.get` | `{ evidenceId }` → `{ evidence: ReviewEvidence, data: base64 }` |
| `review.evidence.remove` | `{ evidenceId }` → void |
| `review.evidence.export` | `{ sessionId, path: LocalAbsolutePath }` → `{ folder: string, files: number }`. INVALID_INPUT `notChosen` without a folder grant |

**Setting:** `review.evidence.retentionDays`, `int(7, 365).default(90)` (`settings.ts`).

### 6.4 Preflight (new `preflight.ts`)

- `PREFLIGHT_WARNINGS = ['noWriteAccess', 'ownPullRequest', 'appNotInstalled', 'advisoryOnly', 'reviewsNotRequired', 'statusNotAccepted', 'checkNameDiffers']`.
- `PullPreflight`:
  - `{ canPush: boolean | null, admin: boolean | null, mine, auth: 'app' | 'token', check: CheckName, warnings: PreflightWarning[], installUrl: string | null, recommendedRuleset: string | null (≤ 8 KiB) }`;
  - plus `branch: { name, protected: boolean | null, requiredChecks: { context: CheckName, app: boolean }[] (≤ 50) | null, reviewsRequired: number | null, dismissStale: boolean | null, rulesUrl: string | null }`.
- `review.preflight` `{ repository, number, check?: CheckName }` → `PullPreflight`.

### 6.5 Approvals (new `approvals.ts`)

- `APPROVAL_REASONS = ['notSignedIn', 'unreachable', 'rateLimited', 'notInstalled', 'noAppIdentity', 'noRepository', 'timeout', 'headMoved', 'baseChanged', 'intermediateCommit', 'noApproval']`.
- `ApprovalStatus`:
  - `{ repository: RepoRef | null, sha: GitSha | null, state: ReleaseGateState, reason: ApprovalReason | null, mode: GateMode | null, summary (one line, ≤ 500) }`;
  - `pull: { number, title, url, state: 'open' | 'merged' | 'closed', headSha, baseRef, mergeSha: GitSha | null } | null`;
  - `record: { kind: 'checkRun' | 'status', name: CheckName, conclusion: 'success' | 'failure' | 'neutral' | 'other', sha, base: GitRefName | null, url: string | null, at } | null`;
  - `approvedBy: { login, at, url: string | null } | null`.
- `review.approvals.forCommit`: `{ projectId?, repository?, environmentKey?, sha?, branch? }` (exactly one of `projectId` and `repository`, exactly one of `sha` and `branch`; `environmentKey` only with `projectId`) → `ApprovalStatus`.

### 6.6 Elsewhere

- **`handoffs.ts`:** `review.approvalFor` becomes final, `{ branch?, sha? }` with at least one (`sha` wins). The `sha` is `GitShaSchema`.
- **`timeline.ts`:** `ReviewSignOffData` gains `baseRef?` and `carried?` (a count).
- **`applets/sites/branches.ts`** (if Q1): `BranchPlanRequest` += `{ kind: 'update'; siteId; pullRequest?: BranchPullRequest }`, and `BRANCH_STEPS` += `checkout` and `restart`. The names are `sites`' to change in review.
- **`version.ts`:** 2.30.0, or the next free minor at merge.

### 6.7 The mock and the contract cases

**The mock** (`packages/mock-core/src/applets/review/**`, and `applets/sites/**` for `update`) implements every new method. The `review` scenario gains:
- #128 tested at an older head: 3 commits, 2 files, 1 step to re-test;
- #131 retargeted from `release` to `main` after an Approve;
- two pieces of evidence (tiny PNGs) on #128;
- preflight variants (#132 the user's own; `acme/docs` without write access; `acme/shop` advisory; the user an admin, so the ruleset text shows);
- approval states for four commits (approved, stale, pending, none);
- *Pull requests to test* with three items.

The mock's evidence keeps bytes in memory, checks magic bytes and caps, and refuses SVG, so the UI can show the refusals.

**Contract cases** in `test/contract/review.contract.ts`, one per method, each `mockOnly: '<PR>'` for the core. A test fails if a `review.*` params schema has a secret-named key.

## 7. PRs in order

```
PR 1 contract (14.8 + mock + cases) ─┬─► PR 2 client, fake, store ─┬─► PR 3 re-test, base, PR checkboxes, text ─► PR 4 watcher, notifications, toTest
                                     │                             ├─► PR 5 evidence
                                     │                             ├─► PR 6 preflight
                                     │                             └─► PR 7 gate registry and provider ─► (deploy's 15.8)
                                     ├─► PR 8 sites: update a branch site (sites lane)
                                     ├─► PR 9 UI re-test ─► PR 10 UI evidence ─► PR 11 UI preflight, checkboxes, Copy link, Deploy this
                                     └─► PR 12 UI integration (Home, verb, approval view)
PR 13 e2e specs, manual checks and docs: after PRs 3–12
```

**Parallelism (at most four workers):**
- Wave 1: PR 1 alone.
- Wave 2: PR 2, PR 8, PR 9 and PR 12.
- Wave 3: PR 3, PR 5, PR 7 and PR 10.
- Wave 4: PR 4, PR 6 and PR 11.
- Wave 5: PR 13.
- Deploy's 15.8 can start once PR 7 merges.

**Shared files:**
- `applets/review/service.ts` (PRs 3–7): each adds one block.
- `sessions.ts`: PR 3's. PR 5 adds one line in `remove` (the sweep).
- `pulls.ts`: PR 4 (the watcher reuses `trackClosed`) and PR 5 (the prune age).
- `test/contract/review.contract.ts`: each core PR drops its own `mockOnly` tags.
- The `pulls` feature: PRs 9, 10 and 11 run in order (they touch `SessionPanel.vue`, `StepRow.vue` and `locales/en.json`). PR 12 is a separate feature.

**Sizes:** S ≈ half a day, M ≈ a day, L ≈ two days.

### PR 1 — Contract 2.30.0 (14.8, with the mock and the contract cases) — L

Title: `feat(contracts): review Phase 2 (2.30.0, REVIEW-8 to REVIEW-17)`.

**Lane:**
- `packages/contracts/src/applets/review/**`;
- `packages/contracts/src/{handoffs,settings,timeline,methods,events,index,version}.ts` and their tests;
- `packages/contracts/src/applets/sites/branches.ts` and its test (Q1);
- `packages/mock-core/src/applets/review/**`, `packages/mock-core/src/applets/sites/**` (the `update` plan), and the `review` scenario's fixtures;
- core stubs: `packages/core/src/applets/review/handlers/{evidence,approvals,preflight,withdraw}.ts` (UNSUPPORTED, naming their PRs); the new fields' defaults in `sessions.ts`'s `view` and in `pulls.ts`; `sites`' refusal of `update` (UNSUPPORTED, PR 8);
- `test/contract/review.contract.ts`.

- [ ] **Task 1: tests first.**
  - `checkboxes.test.ts`: §3.6's rules, review focus 4, caps, CRLF bodies, ticked boxes.
  - `evidence.test.ts`: limits, base64 length, reasons.
  - `preflight.test.ts`, `approvals.test.ts`: shapes, caps, the one-of refinements.
  - `methods.test.ts` and `events.test.ts`: the new methods, old session JSON parsing with the defaults.
  - `handoffs.test.ts`: `review.approvalFor` is final and needs one of `branch` and `sha`.
  - `catalog.test.ts`: method and event counts.
  - The test that no `review.*` params schema has a secret-named key.
- [ ] **Task 2: the schemas and types** of §6.
- [ ] **Task 3: the mock and its scenario** (§6.7), with `mock-core/test/review/{retest,evidence,preflight,approvals,to-test}.test.ts`.
- [ ] **Task 4: the contract cases,** `mockOnly` per PR.

### PR 2 — Core: the GitHub client's Phase 2 calls, the fake GitHub, and the store — M

Title: `feat(review): GitHub client calls and store for Phase 2 (REVIEW-8, REVIEW-10, REVIEW-11, REVIEW-13, REVIEW-15)`.

**Lane:**
- `packages/core/src/applets/review/github/**`;
- `test/fake-github/**`;
- the migration `0NN-review-phase2.sql` (the next free number);
- `packages/core/src/store/sqlite/{review-sessions,review-evidence}.ts`, `store/types.ts`, `store/sqlite/index.ts` and `store/memory.ts`.

- [ ] **Tests first:**
  - `client.test.ts` against the fake, for each call of §3.9: compare (`ahead`, `diverged`, 404, 300 files, over the cap), `pull` with `merged`, rules, branches, commit pulls, check runs (an App's and another App's), statuses, reviews, search;
  - malformed answers skipped or refused; ETags; `rateLimit` recorded per account;
  - the fake's `test/server.test.ts`: the new routes and fixtures (a retargeted pull request, a force-pushed one, rulesets, classic protection, check runs with `app.client_id`);
  - the store: the new columns, evidence rows, the move on supersede in one transaction, and the cascade.
- [ ] **`GitHubApi` gains** `compare`, `pullState` (in `pull`'s detail), `branchRules`, `branch`, `commitPulls`, `checkRuns`, `statuses`, `reviews`, `searchRequested`, `createCheckRun` reused for withdraw, and `rateLimit(accountId)`.
- [ ] **The migration:**
  - `review_sessions` += `current_base_ref`, `updated_from`, `notified_sha`, `notified_base`, `notified_merged`;
  - the `review_evidence` table and its index on `session_id`.
- [ ] **Store calls:** `reviewSessions.insert(row, supersededId)` moves evidence; `reviewEvidence.{insert,list,get,remove,totalBytes,orphans,olderThan}`.

### PR 3 — Core: re-test, base changes, the PR's checkboxes, and the posted text — L

Title: `feat(review): re-test on new commits, base changes and the pull request's checkboxes (REVIEW-8, REVIEW-9, REVIEW-14)`.

**Lane:** `packages/core/src/applets/review/{sessions,retest,withdraw,markdown,submit,pulls}.ts` (`pulls.ts` only for `checkboxes` in the detail), `handlers/{sessions,withdraw}.ts`, their tests, and this PR's contract cases.

- [ ] **Tests first:**
  - `retest.test.ts`: `affectedSteps` (globs, braces, renames, a throwing glob, `!`, titles changed), and every "everything" case (diverged, behind, unknown, truncated, base changed);
  - `sessions.test.ts`: `updateHead` (carried, re-test, new steps, extras, checkboxes again, a checklist gone, `headUnchanged`, the target kept);
  - `base.test.ts`: `currentBaseRef` follows `refreshHead`, Approve blocked, the warning;
  - `withdraw.test.ts`: preview and post, the hash binding, `nothingToWithdraw`, token mode posts a status;
  - `markdown.test.ts`: the base line and marker (a base with quotes and backslashes), carried marks, *From the pull request*, evidence counts, the status suffix that doesn't fit, review focus 4.
- [ ] `compare` and `updateHead` (§3.1), base tracking (§3.2), `pullSteps` in `start`, withdraw, and the posted text.

### PR 4 — Core: the watcher, notifications and *Pull requests to test* — M

Title: `feat(review): notifications for tested pull requests and Home's list (REVIEW-10, REVIEW-16)`.

**Lane:** `packages/core/src/applets/review/{watch,to-test}.ts`, `pulls.ts` (the watcher reuses `trackClosed`), `handlers/pulls.ts` (`toTest`), `service.ts` (one block), `packages/core/src/start.ts` (may touch: start and stop the watcher), and tests.

- [ ] **Tests first** (`watch.test.ts`, `to-test.test.ts`, fake timers and an in-memory `GitHubApi`):
  - a new head notifies once, also across a restart (`notified_sha`);
  - a base change notifies; a merge notifies with the approval link; a closed pull request doesn't;
  - at most 50 sessions; 0 minutes polls nothing;
  - the rate-limit reserve and the pause until reset;
  - no write call is ever made (the fake API throws on any POST);
  - `toTest` ordering and the 20 cap; a search that's rate-limited lists the host as unreachable.
- [ ] The watcher (§3.3) and `review.pulls.toTest` (§3.8).

### PR 5 — Core: evidence — M

Title: `feat(review): screenshots per step, stored locally without metadata (REVIEW-11, REVIEW-12)`.

**Lane:** `packages/core/src/applets/review/evidence/**` (`sniff.ts`, `strip.ts`, `store.ts`, `export.ts`, `retention.ts`), `handlers/evidence.ts`, `service.ts` (one block), `sessions.ts` (the sweep in `remove`), `pulls.ts` (the prune age), and tests with fixture images under `packages/core/test/fixtures/review-evidence/`.

- [ ] **Tests first:**
  - `sniff.test.ts`: each type; SVG, GIF and HEIC refused; truncated files; dimension caps; the header bomb;
  - `strip.test.ts`: EXIF GPS (JPEG), `eXIf` and `iTXt` (PNG), `EXIF` and `XMP ` and the `VP8X` flags (WebP) removed. The stripped bytes keep their image chunks unchanged (comparing chunk bodies), and APNG frames survive;
  - `store.test.ts`: write, rename, row; insert failure unlinks; the sweep; the 50 and 2 GiB caps; moving on supersede;
  - `export.test.ts`: needs a folder grant, never overwrites (`-2`), names, the report's escaping;
  - `retention.test.ts`.
- [ ] §3.4.

### PR 6 — Core: preflight — S

Title: `feat(review): preflight warnings and recommended branch rules (REVIEW-13)`.

**Lane:** `packages/core/src/applets/review/preflight.ts`, `handlers/preflight.ts`, `service.ts` (one block), and tests.

- [ ] **Tests first** (`preflight.test.ts`, against the fake):
  - each warning; rulesets only, classic only, both, neither;
  - 403 on rules leaves the part unknown;
  - token mode with a check pinned to an app;
  - the ruleset text only for admins, with and without an app id;
  - `installUrl` only with an `appSlug`;
  - the 5-minute cache.
- [ ] §3.5.

### PR 7 — Core: the release-gate registry and `review`'s provider (14.12) — M

Title: `feat(core): the release-gate registry and the review approval gate (REVIEW-15)`.

**Lane:** `packages/core/src/gates/**`, `packages/core/src/applets/review/{release-gate,approvals}.ts`, `handlers/approvals.ts`, `service.ts` (one block), and tests.

- [ ] **Tests first:**
  - `gates/registry.test.ts`: discovery, parallel runs, the 10 s timeout with the mode, a throw, a malformed result, sorting, no providers;
  - `release-gate.test.ts`, against the fake, for every row of §3.7's table: squash, rebase and merge commits; review focus 1 and 5; token mode; the mode defaults; `off`;
  - `approvals.test.ts`: branch resolution and the one-of params.
- [ ] §3.7.

**Notes for deploy's 15.8:** call `releaseGates(services).check({ projectId, environmentKey, ref: { sha } }, signal)` from the plan and again in `approve`. The registry never throws.

### PR 8 — `sites`: update a branch site to a new head — M

Title: `feat(sites): move a branch site to a new head (<next SITES id>)`. Built by a `sites` worker.

**Lane:** `packages/core/src/applets/sites/branches/**`, `packages/app/src/applets/sites/features/manager/**` (the Run branch dialog plans `update` when the branch already runs), and tests. It writes `e2e/specs/sites-branch.spec.ts`'s new case but doesn't run it.

- [ ] **Tests first:**
  - the `update` plan: fetch; checkout detached at the reviewed SHA; vendor and node modules only when their lockfiles changed; migrate and never seed; build; restart; the database kept;
  - the refusal when the fetched commit isn't the reviewed one;
  - recipe commands asked again when they changed;
  - a fork's run asked again for the new head (RV5).
- [ ] The plan and the runner steps, and the dialog.

### PR 9 — UI: re-test and base changes — M

Title: `feat(review): Update, steps to re-test and base changes in the session panel (REVIEW-8, REVIEW-9)`.

**Lane:** `packages/app/src/applets/review/features/pulls/**`, `packages/app/test/browser/review-retest.spec.ts`, `packages/app/test/browser/a11y/keyboard-review.spec.ts` (the new controls).

- [ ] **Tests first:**
  - component tests: the banner's text from the comparison, carried and re-test pills, the previous result, `baseChanged` blocking Approve, the withdraw dialog;
  - `review-retest.spec.ts`: Update on #128, withdraw on #131, light and dark screenshots.
- [ ] **The banners** (`review.banner.update`, `review.banner.compare`, `review.banner.baseChanged`, `review.banner.withdraw`) and the withdraw dialog (`review.withdraw.preview`, `review.withdraw.post`).
- [ ] **Step pills** (`review.step.<id>.retest`, `review.step.<id>.carried`).
- [ ] **The target menu:**
  - **Update the branch site** (`review.target.updateSite`);
  - **Reset to clean state** (`review.target.reset` → `sites.resetBranchDatabase { siteId }`);
  - **Open database** (`review.target.openDatabase` → `database.openConnection` with the branch site's connection and database, from `sites.branches.get`);
  - each hidden when its command is absent.

### PR 10 — UI: evidence — M

Title: `feat(review): screenshots per step, viewer, Copy image and Export evidence (REVIEW-11, REVIEW-12)`.

**Lane:** `packages/app/src/applets/review/features/pulls/**` (an `evidence` store and components), `packages/app/test/browser/review-evidence.spec.ts`.

- [ ] **Tests first:**
  - component tests: paste only on a focused row (not in a note), drop, pick, the quick refusals, the viewer's keys (←, →, Escape), Copy image converting JPEG to PNG, the delete confirmation, blob URLs revoked;
  - `review-evidence.spec.ts`: add, view, copy (the fake clipboard), export (the mock's dialog grant), an SVG refused, screenshots.
- [ ] **Test ids:** `review.step.<id>.evidence.add`, `review.step.<id>.evidence.<evidenceId>`, `review.evidence.viewer`, `review.evidence.prev`, `review.evidence.next`, `review.evidence.copy`, `review.evidence.remove`, `review.evidence.export`.

### PR 11 — UI: preflight, the PR's checkboxes, Copy link and Deploy this… — M

Title: `feat(review): preflight warnings, pull request checkboxes, Copy link and Deploy this (REVIEW-13, REVIEW-14, REVIEW-15, REVIEW-17)`.

**Lane:** `packages/app/src/applets/review/features/pulls/**`, `packages/app/test/browser/review-preflight.spec.ts`.

- [ ] **Tests first:**
  - component tests: each warning's banner; the rules dialog for admins only; the checkbox section and its toggle; Copy link's text; **Deploy this…** only after an Approve with a Project and the command present;
  - `review-preflight.spec.ts`.
- [ ] **Test ids:** `review.preflight.<warning>`, `review.preflight.rules`, `review.rules.copy`, `review.rules.open`, `review.checklist.fromPull`, `review.checklist.pullSteps`, `review.session.copyLink`, `review.finish.deploy`.

### PR 12 — UI: the `integration` feature — M

Title: `feat(review): Home's pull requests to test, the test verb and the approval view (REVIEW-15, REVIEW-16, REVIEW-17)`.

**Lane:** `packages/app/src/applets/review/features/integration/**`, `packages/app/test/browser/review-integration.spec.ts`.

- [ ] **Tests first:**
  - component tests: section ordering, hidden and empty states, the throttle;
  - the verb's argument forms (number, `#n`, URL, branch, a branch with none or several);
  - the approval dialog in every state;
  - `review-integration.spec.ts`: Home rows open the panel; "test feature/refunds"; a `review.testPullRequest` link and a `review.approvalFor` link leave the mock's post log empty (§4.2); review focus 7.
- [ ] **Home section** `review-to-test` (order 38; `review.home.item.<owner>/<name>#<n>`).
- [ ] **Command `review.test`** with its verb.
- [ ] **Command `review.approvalFor`** (`handoff` with `describe`) and its dialog (`review.approval.dialog`, `review.approval.test`, `review.approval.open.<pull|record|review>`).

### PR 13 — e2e specs, manual checks and docs — S

Title: `test(review): Phase 2 e2e specs and manual checks (REVIEW-8 to REVIEW-17)`.

**Lane:** `e2e/specs/review-phase2.spec.ts`, `e2e/pages/review.ts`, `e2e/manual-checks.yaml` (REVIEW entries, including design §5.4 under its new ids), and the review README files.

- [ ] **Specs written, not run:**
  - against the fake GitHub, push a commit after an Approve: the notification, the banner, Update, carried and re-test steps, sign off again;
  - retarget: Approve blocked, withdraw posts one `failure` check run;
  - add, export and delete a screenshot;
  - preflight on an advisory repository;
  - the gate's states through `review.approvals.forCommit`;
  - Home's list;
  - a deep link posts nothing.
- [ ] **Manual checks** (real GitHub, the maintainer's sandbox):
  - Withdraw blocks a merge;
  - classic protection vs rulesets in preflight;
  - the `app.client_id` match.

## 8. Questions for the maintainer (the build uses the default unless you say otherwise)

| # | Question | Default |
|---|---|---|
| Q1 | **Update** needs `sites` to move a running branch site to a new head. Add `BranchPlanRequest { kind: 'update' }` to PR 1, and build it in PR 8 with a `sites` worker? | Yes. Until it merges, Update makes the new session and the target bar says the site serves the old commit |
| Q2 | Does the gate's `approved` also need an APPROVED review on that commit (the approver GitHub attributes), not only this App's `success` check? | Yes: a check run can be created under the App's name by any collaborator who uses it |
| Q3 | On a retarget, block Approve, re-test every step on Update, and offer a previewed **Withdraw the QA check** (a `failure` record)? | Yes. Never automatic |
| Q4 | A core watcher polls tested pull requests every `review.refreshMinutes` (0 = off) for notifications, with at most 50 sessions from the last 30 days? | Yes |
| Q5 | Steps without `paths` are carried on Update, but every step is re-tested when the comparison isn't a clean fast-forward with a complete file list, or the base changed? | Yes |
| Q6 | Evidence across all sessions is capped at 2 GiB, refusing new screenshots past it? | Yes |
| Q7 | Evidence goes `review.evidence.retentionDays` (7–365, default 90) after its pull request closes, and sessions after the longer of that and 90 days? | Yes |
| Q8 | Evidence moves to the new session on Update and Start over, labelled with the commit it was taken on? | Yes |
| Q9 | Home's list searches review requests across every repository the account reaches (one search per account, 20 rows)? | Yes |
| Q10 | The gate checks the pull request that produced the deployed commit, not every pull request merged since the last deploy? | Yes; the range is Phase 3 |
| Q11 | The PR's checkboxes ignore the author's ticks, skip fenced code and HTML comments, and are on by default (`pullSteps`)? | Yes |
| Q12 | Requirement ids REVIEW-1 to REVIEW-7 for Phase 1 (design §2.1 items 1–7) and REVIEW-8 to REVIEW-17 for Phase 2 (§9)? | Yes |
| Q13 | The lane amendments: PR 1 into `sites`' contract and mock; PR 4 into `start.ts`; PR 8 into `sites`' core and UI; PR 13 into `e2e/manual-checks.yaml`? | Approved |
| Q14 | **GitHub facts to verify** before the PRs that rely on them: (1) a check run's `app` object carries `client_id` (PR 7); (2) `GET /rules/branches/{b}` and `GET /branches/{b}`'s `protection` are readable with the App's read permissions (PR 6); (3) a `failure` check run created with a user token replaces the success for a required check (PR 3); (4) whether GitHub's ruleset import accepts the JSON shape of §3.5 (PR 6). | The build follows GitHub's documentation; the manual checks of PR 13 confirm them |
| Q15 | The stakeholder hand-off (§5): spec option 1 (CI builds an image per head, {brand} runs it through `sites`) as a Phase 3 design shared by `sites` and `review`? | Yes. Phase 2 only keeps the three seams open |
| Q16 | `brand.json` gains `github.appId` and `github.appSlug` in your App PR, so the install link and the gate's fallback work? | Yes, when the App exists |

## 9. Requirement coverage

**Phase 1** (retroactive, design §2.1), for `e2e/manual-checks.yaml` and later PR titles:

| Id | Requirement |
|---|---|
| REVIEW-1 | The applet appears: rail tile, shortcut, palette entries, the pull-request sidebar and the session panel. |
| REVIEW-2 | Sign in to GitHub with the device flow or a token. Accounts live in Settings → Accounts. |
| REVIEW-3 | Choose a repository: the Project's, or one typed. |
| REVIEW-4 | List open pull requests (All open, Review requested, Mine) and open one. |
| REVIEW-5 | Start a session on the head, which it pins, at a URL or through Run locally. |
| REVIEW-6 | Work the base branch's checklist (or the built-in or typed one): a result and a note per step. |
| REVIEW-7 | Sign off: preview exactly what is posted, then post the review, the summary comment and the check run or status. |

**Phase 2:**

| Id | Requirement | PRs |
|---|---|---|
| REVIEW-8 | Re-test on new commits: what changed, the steps to re-test by `paths`, carried results, Update through `sites`. | 1, 2, 3, 8, 9 |
| REVIEW-9 | A sign-off records its base. A retarget blocks Approve, the gate calls it stale, and the tester can withdraw the check. | 1, 3, 7, 9 |
| REVIEW-10 | Notifications for tested pull requests with new commits, a new base, or a merge. | 1, 2, 4 |
| REVIEW-11 | Screenshots per step (paste, drop, pick), stored locally with metadata stripped, within limits, with retention. | 1, 2, 5, 10 |
| REVIEW-12 | The evidence viewer, Copy image, and Export evidence to a chosen folder. | 1, 5, 10 |
| REVIEW-13 | Preflight warnings, and the recommended branch rules for an admin. | 1, 2, 6, 11 |
| REVIEW-14 | The pull request's checkboxes become steps under *From the pull request*. | 1, 3, 11 |
| REVIEW-15 | The deploy gate: the registry, the provider, `review.approvals.forCommit`, the `review.approvalFor` view and Deploy this…. | 1, 2, 7, 11, 12 |
| REVIEW-16 | Home's *Pull requests to test*. | 1, 4, 12 |
| REVIEW-17 | The palette verb, the `review.testPullRequest` deep link and Copy link. | 1, 11, 12, 13 |

Every row has an e2e case in PR 13, written and left for the dev run.

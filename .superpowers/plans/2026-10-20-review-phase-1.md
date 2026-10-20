# Test & approve (`review`) — Phase 1 implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Write each task's tests first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** WP 14.1 (contract, mock and contract cases) is open as its own PR; WP 14.2 is built on a local branch and pushed once 14.1 merges (Superset task ROB-145). WPs 14.3, 14.5, 14.6 and 14.7 are for the next workers.

**Goal:** Phase 1 of the review spec, the "testable" slice (§2.1 items 1–7): sign in to GitHub (device flow or token), pick a repository and an open pull request, start a session on its head, work a checklist read from the base branch, and post an Approve, Request changes or Comment only sign-off (review, summary comment, check run or commit status) under the tester's own identity. Test at a URL works without `sites`; Run locally (14.7) works once `sites`' Phase 2 lands.

**Spec:** `docs/superpowers/specs/2026-10-20-review-applet-design.md` with its coordinator approval (2026-10-20). Read with `02-contracts.md` §5 and §12, the suite principles spec (egress §3, timeline §6), the `sites` spec §4.5–§4.6 and §9 (the branch-run seam), and the code applet as the model applet.

**Tech stack:** TypeScript, zod 4, Vitest, the contract harness (`test/contract/_harness`), Vue 3 with the `Common*` wrappers, Playwright (browser specs against the mock; e2e specs written, never run by workers). One new workspace package, `@suite/fake-github` (`test/fake-github`, Node's `http` only). No new third-party dependencies.

---

## 1. Work packages and order

| WP | Title | Depends on | Runs in parallel with |
|---|---|---|---|
| **14.1** | Contracts, mock and contract cases (folds 14.4 in, §2 item 1) | — | — |
| **14.2** | Core: accounts, device flow, GitHub client, fake GitHub | 14.1 | 14.3, 14.5, 14.6 |
| **14.3** | Core: the review service | 14.1 (tests on an in-memory `GitHubApi`); 14.2 merged for its contract flip | 14.2, 14.5, 14.6 |
| **14.5** | Accounts UI | 14.1 (its mock) | 14.2, 14.3, 14.6 |
| **14.6** | Applet UI | 14.1 (its mock); opens sign-in by command id `accounts.signIn` | 14.2, 14.3, 14.5 |
| **14.7** | Run locally through `sites` | 14.6; `sites`' 13.1 merged (its branch seam and mock) | — |

After 14.1 merges, four workers run 14.2, 14.3, 14.5 and 14.6 at once. 14.3 codes against `GitHubApi` and `AccountsApi` (frozen in 14.1 as `packages/core/src/applets/review/github/api.ts` and `packages/core/src/accounts/api.ts`) with in-memory fakes. The coordinator merges 14.2 before 14.3 so 14.3 can flip its contract cases against the fake GitHub. 14.5 and 14.6 touch different folders; 14.6 only opens the sign-in dialog by command id.

## 2. Builder's choices

The spec made the design calls. Where it left a choice, these are the calls made here (all in 14.1's contract unless noted):

1. **14.4 is folded into 14.1.** The Phase 1 brief puts the mock with fixtures and the contract cases in the contract PR (as `sites` did with 13.4). 14.4's paths are 14.1's. 14.2 removes `mockOnly` from `test/contract/accounts.contract.ts`, 14.3 from `review.contract.ts`, as their handlers land.
2. **`review.submit` is `review.submit.post`.** The typed client builds one nested object per dot, so `review.submit` (a method) and `review.submit.preview` (a group member) would give the key `submit` a union type that is neither callable nor a namespace.
3. **`ReviewTarget`'s site variant is `{ kind: 'site'; branch; siteId | null }`**, not `{ runId }`. The run is applied in `sites`' own dialog, so `review` never learns its run id; it finds the branch site by branch (`pr-<n>`) through `sites.branches.get`, as spec §3.4 step 2 says. `siteId` fills in once the run has made the site.
4. **`BaseChecklists.problem` is `{ message, line | null }`**, like `Project.fileError`, because the banner shows "the file's error and line" (§4.1).
5. **`accounts.signIn.changed` carries `error?: SuiteError`** for `failed`, so the dialog can say why.
6. **`GitHubApi` (§3.7)** has `pulls()` without a filter plus `reviewRequested()` (numbers): GitHub's search returns issues without head commits, so the service lists the open pull requests once and filters them; `mine` is the author's login. It adds `installedRepositories()` for `review.repositories.list` (`[]` in token mode). Ids are strings (GitHub's are 64-bit). Comments come back as `{ id, url }`, posted items as `PostedItem { id, url | null }` (a status has no page).
7. **A pull request's current session is the latest one that isn't superseded** (open, or submitted). `review.sessions.start` returns it unless `restart`; a submitted session can be edited and signed off again (the e2e's "sign off again with Request changes"). 14.3's migration makes the unique index `where state != 'superseded'`.
8. **A session carries its steps with their results** (`ReviewStep`: the checklist step plus `addedByTester`, `result`, `note`), plus `author` and `mine`. The tester's own steps get ids `added-<slug>` (de-duplicated), so their results survive edits to the others. `review.sessions.update`'s `environment` patch takes only `browser`: the core fills in the OS.
9. **Shared pure helpers in contracts**, so the core, the mock and the UI agree: `verdictBlocks()` (§3.5's availability rules), `stepCounts()`, `parseRepoText()` (owner/name, host/owner/name, URLs, scp-style and `ssh://` remotes, Enterprise and `ghe.com` hosts), `parsePullText()` (URL, `owner/name#n`, `#n`, `n`), `reviewChecklists()` and `slugifyStepTitle()`/`uniqueStepId()`, plus the data `BUILT_IN_CHECKLIST`, `DEFAULT_CHECK_NAME` (`QA`), `VERDICT_POSTS` (§3.5's table) and `SUMMARY_COMMENT_MARKER`. 14.3's `repository.test.ts` covers remote URLs through `parseRepoText`; the parser's own cases live in the contract tests.
10. **PREVIEW_REQUIRED from `review.submit.post`** carries `SignOffPreviewRequiredData { reason: 'missing' | 'mismatch' }`, without the ladder's `riskClass`: a sign-off touches no environment (§3.11).
11. **`NAMESPACE_OWNERS.accounts = 'shared'` only.** The spec's events are `accounts.signIn.changed` and `accounts.changed`, so no `account` namespace is needed.
12. **`review.repositories.resolve`** rejects INVALID_INPUT (`data.reason: 'notARepository'`) for text that names no repository and NOT_FOUND for a Project with neither `review.repository` nor a git remote; with no account for the host it answers `accountId`, `defaultBranch` and `canPush` as null.
13. **`CONTRACT_VERSION` 2.15.0**, the next free minor on `origin/dev` (after `sites`' 2.13.0 and WP 4.1's 2.14.0). `APPLET_IDS` is `['database', 'code', 'sites', 'review']`, rail order; `deploy` goes last.
14. **The mock** keeps its accounts and review state in `WeakMap`s keyed by `MockState` (no new `MockState` fields, so it doesn't collide with `sites`' mock), in memory only. A new scenario flag `accounts` seeds ana on github.com. The shop Project's fixture file gains `review: { repository: 'github.com/acme/shop' }`. `sha256Hex` moves from the code applet's mock to `runtime/hash.ts` so both applets use it.
15. **The mock's fixed behaviours** (documented in `packages/mock-core/src/applets/review/github.ts`): #128 and #131 ask for the user's review; #134 is the user's own and its base `release/1.x` has an invalid checklist; #131 is from a fork and was approved two commits ago (seeded in `review`); #132 is a draft whose head moves as soon as a session starts; #131's first check run fails, so its sign-off is partial until **Retry the rest**; `acme/blog` has no pull requests and no write access, `acme/legacy` lacks the App, `acme/limits` is rate-limited. Sign-in: client ID `Iv1.denied` / `Iv1.expired` end so, anything else is approved after 2 s; a token starting `bad` is refused with AUTH_FAILED. The fake GitHub (14.2) seeds the same repositories, pull requests and project files, so the contract cases run on both targets unchanged.

16. **From the review of #145** (`briefs/review-phase1-reviews.md`): every list is capped (`review.repositories.list` is a `boundedList` of `REPOSITORIES_LIST_MAX`; `PULLS_LIST_MAX` 100, `SESSIONS_LIST_MAX`, `SUBMISSIONS_MAX`, 20 checklists, `ACCOUNTS_MAX`), as are the strings a code host sends (title, login, URLs); a URL target never carries credentials; account hosts are never IP literals; refs follow git's rules through the shared `isRefName` (`packages/contracts/src/git.ts`, also `sites`'); an ad-hoc checklist's steps are `addedByTester` and everything posted names the checklist's source; `accounts.signIn.cancel` answers NOT_FOUND to any window but the one that started the flow; a sign-in in progress uses the egress source `{ kind: 'account', id: flowId }`; PREVIEW_REQUIRED from `review.submit.post` may say `expired`; the preview hash covers `headSha`.

## 3. WP 14.1 — contracts, mock and contract cases (this PR)

**Branch:** `contracts/review-phase-1` from `origin/dev`. **Version:** 2.14.0 → 2.15.0, additive.

- [x] `packages/contracts/src/accounts.ts`: `Account`, `DeviceFlow`, `SignInState`, `AccountChangeReason`, the host, client ID and token schemas, the error data (`AccountAuthFailedData`, `AccountRequiredData`, `RemoteForbiddenData`, `RateLimitedData`), `ACCOUNTS_METHODS` (6, impl 14.2) and `ACCOUNTS_EVENTS`.
- [x] `packages/contracts/src/applets/review/`: `repos.ts` (`RepoRef`, sha/ref/number schemas, the two parsers), `checklists.ts` (the project-file section with `paths` and `gates`, normalised checklists, the built-in one), `sessions.ts`, `pulls.ts`, `submit.ts` (preview, warnings, verdict table, marker, `ReviewStaleData`, `ReviewSignOffData`), `methods.ts` (13, impl 14.3), `events.ts`.
- [x] Shared files: `applets.ts`, `errors.ts` (four codes), `settings.ts` (`review.refreshMinutes`, 5, 0–60), `handoffs.ts` (`review.testPullRequest` final), `methods.ts`, `events.ts`, `index.ts`, `version.ts`.
- [x] Tests: `src/__tests__/accounts.test.ts`, `src/applets/review/__tests__/{section,methods,events}.test.ts`; parity lines in `types.test.ts`; `catalog.test.ts` (194 methods, events and routing), `settings.test.ts` (59 keys), `errors.test.ts`, `applets.test.ts`, `handoffs.test.ts`, `schemas.test.ts`; `packages/rpc/src/__tests__/typed.test.ts`; the settings coverage gap for `review.refreshMinutes` until 14.6.
- [x] Core stubs: `packages/core/src/handlers/accounts.ts` (`pendingHandlers('14.2', …)`), `packages/core/src/applets/review/handlers/{repositories,pulls,sessions,submit}.ts` (`'14.3'`); the §3.7 interfaces `packages/core/src/accounts/api.ts` and `packages/core/src/applets/review/github/api.ts`; `packages/core/test/handlers.test.ts` (50 files, every `accounts.*`/`review.*` method UNSUPPORTED naming its WP).
- [x] Mock: `packages/mock-core/src/runtime/accounts.ts`, `src/handlers/accounts.ts`, `src/applets/review/{github,sessions,posts,state}.ts` and `handlers/*` (the core's four files); scenarios `review` and `review-empty`; `test/review/review.test.ts` (the fixed behaviours of §2 item 15), `every-method.test.ts`, `catalog.test.ts`, `fixtures.test.ts`.
- [x] Contract cases: `test/contract/accounts.contract.ts` (`mockOnly: '14.2'`) and `test/contract/review.contract.ts` (`mockOnly: '14.3'`); the param-validation cases run on both targets now.

## 4. WP 14.2 — core: accounts, the device flow, the GitHub client and the fake GitHub

**Branch:** `wp/14.2-accounts-github`. **Owns:** `packages/core/src/accounts/**`, `packages/core/src/handlers/accounts.ts`, `packages/core/src/applets/review/github/**`, the accounts migration, `store/sqlite/{accounts,account-secrets}.ts`, `test/fake-github/**`. **May touch:** `store/types.ts`, `store/sqlite/index.ts`, `store/memory.ts` (the in-memory `AppStore` must implement the new repositories), `pnpm-workspace.yaml`, the Network settings locale, `apps/desktop/src/core-entry.ts`, `startCore`'s options and the contract harness's core target (one option: the fake's base URL), `test/contract/accounts.contract.ts`.

### 4.1 Files and interfaces

- [ ] `test/fake-github/` (`@suite/fake-github`, private): `src/server.ts` `startFakeGitHub(options?) → { url, state, requests, close() }`, a `node:http` server on `127.0.0.1:0` serving both the web host (`/login/device/code`, `/login/oauth/access_token`) and the API under one base URL; `src/fixtures.ts` (§2 item 15's repositories, pull requests and project files per ref, the user `ana`); switches `failNext({ path, status })` for 401-then-refresh, 403 not-installed, 404, 422 and 5xx; ETags and 304s, `Link` pagination, `x-ratelimit-*` headers; the device flow approves after the first poll (or on `approve(flowId)`); every request recorded without its `Authorization` header.
- [ ] `packages/core/src/accounts/hosts.ts`: `hostEndpoints(host, testBase?) → { web, api, rules }`: github.com → `https://github.com`, `https://api.github.com`, rules `github.com:443` (`signIn`) and `api.github.com:443` (`api`); an Enterprise Server host → `https://<host>`, `https://<host>/api/v3`, one rule for both reasons; `<sub>.ghe.com` → `https://<sub>.ghe.com`, `https://api.<sub>.ghe.com`. With a test base URL (only when `SUITE_TEST=1`) both map to it and no external rule is registered.
- [ ] `packages/core/src/accounts/http.ts`: one request through `gate.fetch` (`redirect: 'manual'`; any redirect to another origin is refused, never followed with the token), JSON only, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version`; the §3.2 error mapping: 401 → AUTH_FAILED, 403 with `x-ratelimit-remaining: 0` or 429 → RATE_LIMITED `{ resetAt }`, 403 "Resource not accessible by integration" → REMOTE_FORBIDDEN `permission` (`appNotInstalled` when the installation lookup says so, with the install URL from `brand.github.appSlug`), SAML → `ssoRequired`, 404 → NOT_FOUND, 422 → INVALID_INPUT, network → CONNECTION_REFUSED / CONNECTION_TIMEOUT / TIMEOUT; GitHub's `message` in `detail`, never a header, URL or token.
- [ ] `packages/core/src/accounts/device-flow.ts`: `start` posts `client_id` (the given one, else `brand.github.appClientId`; INVALID_INPUT when both are empty), keeps `device_code` in memory, polls `/login/oauth/access_token` at `interval` (+5 s on `slow_down`), ends on `expired_token` / `access_denied` / cancel / the window closing, and on success calls `GET /user` and saves the account. One-off egress rules live for the flow (`oneOffGrant`).
- [ ] `packages/core/src/accounts/tokens.ts`: encrypt through `services.secrets.encrypt`, decrypt through `main.secrets.decrypt` only inside `request`; refresh 5 min before expiry, single-flight per account, once more after a 401; a failed refresh marks the account `expired` (`accounts.changed` reason `expired`) and rejects AUTH_FAILED `{ reason: 'expired' | 'revoked' }`. Memory-only accounts keep tokens in a `Map` and are dropped when the core stops.
- [ ] `packages/core/src/accounts/service.ts`: `accountsService(services)` (a `WeakMap` per `CoreServices`, like `codeService`): `list`, `startSignIn`, `cancelSignIn`, `addToken` (validated with `GET /user`; one account per kind and host, replacing after the UI's confirmation), `test` (`GET /user` and `GET /rate_limit`), `remove` (deletes tokens, `revokeOwner({ kind: 'account', id })`), and `AccountsApi` (`forHost`, `request`). Standing egress rules per saved account, registered at start-up and on save (`standingGrant`), with purpose `{ applet: 'core', reason: 'api' | 'signIn', source: { kind: 'account', id } }`: accounts are suite-level (RV2), so the ledger lists them by account, not by applet.
- [ ] `packages/core/src/handlers/accounts.ts`: the six handlers on the service; `accounts.addToken`'s params are never logged.
- [ ] Store: migration `0NN-accounts.sql` (number in merge order) with `accounts` and `account_secrets` as §3.3 writes them; `store/sqlite/{accounts,account-secrets}.ts`; `AppStore.accounts` and `.accountSecrets` in `types.ts`, `memory.ts`, `sqlite/index.ts`.
- [ ] `packages/core/src/applets/review/github/client.ts`: `createGitHubApi(accounts: AccountsApi): GitHubApi`, which refuses a repository whose host isn't the account's (INVALID_INPUT) before sending anything, with `cache.ts` (per account and path: ETag and parsed body; a 304 answers from it). `pulls` reads at most one page of 100; `installedRepositories` follows `Link` pagination up to 10 pages; `file` decodes the contents API's base64 (≤ 1 MB, else treated as invalid); `findMarkedComment` pages comments (≤ 10 pages) and matches marker and login.
- [ ] `apps/desktop/src/core-entry.ts`: passes `SUITE_TEST_GITHUB_URL` to the core only when `SUITE_TEST=1`.
- [ ] Network settings locale: the `account` source ("GitHub ({name})") and the reasons `api` and `signIn`.

### 4.2 Tests (write first)

- [ ] `packages/core/src/accounts/__tests__/device-flow.test.ts`: approve, `slow_down` (+5 s), `expired_token`, `access_denied`, cancel, a 5xx while polling (`failed` with the error), the device code never in an event or log.
- [ ] `refresh.test.ts`: refresh 5 min before expiry; two concurrent requests refresh once; a 401 refreshes and retries once; a second 401 or a refused refresh → AUTH_FAILED and state `expired`.
- [ ] `egress-rules.test.ts`: the exact rule set per host kind (github.com, an Enterprise Server host, `<sub>.ghe.com`), one-off rules for a flow that end with it, standing rules after save, revoked on remove; nothing registered for a test base URL.
- [ ] `secrets.test.ts`: tokens encrypted at rest (no plaintext in the database file), memory-only accounts never written, the weak-backend status passed through.
- [ ] `redaction.test.ts`: a captured logger and every error path: no token, `Authorization` header or token-bearing URL in a log line, an error's message, detail or data.
- [ ] `packages/core/src/applets/review/github/__tests__/client.test.ts` against the fake: every Phase 1 endpoint, 304s answered from the cache, pagination, the rate limit → RATE_LIMITED, 403 → REMOTE_FORBIDDEN, 404 → NOT_FOUND, a cross-host redirect refused.
- [ ] `test/contract/accounts.contract.ts` loses `mockOnly`; the core target starts the fake GitHub.
- [ ] `test/fake-github/test/server.test.ts`: the fake's own switches and recording.

## 5. WP 14.3 — core: the review service

**Branch:** `wp/14.3-review-service`. **Owns:** `packages/core/src/applets/review/**` except `github/**` and `release-gate.ts`; the review migration and `store/sqlite/review-*.ts`. **May touch:** `store/types.ts`, `store/memory.ts`, `store/sqlite/index.ts`, `test/contract/review.contract.ts`.

### 5.1 Files and interfaces

- [ ] `service.ts`: `reviewService(services)` over `GitHubApi` and `AccountsApi` (both injectable for tests).
- [ ] `repository.ts`: `resolve` (a Project's `review.repository`, else its `gitRemote` fact, through `parseRepoText`), `list`.
- [ ] `pulls.ts`: the open list filtered by `reviewRequested()` numbers and the login; `lastSession` from the store; `pull` with the body capped at 64 KB.
- [ ] `checklists.ts`: the base ref's project file through `file()`, `JSON.parse` with the line of a syntax error, `ProjectFileSchema` then `ReviewSectionSchema`, `reviewChecklists()`; the built-in checklist and `problem` otherwise.
- [ ] `sessions.ts`: start (pins the head; the PR's current session, §2 item 7), update, setStep, list, get (refreshes `headSha` from the pull request), remove; `review.sessions.changed`.
- [ ] `markdown.ts`: the review body, check-run summary and comment (§3.5): "Tested 3f2a1c0 · 6 of 7 passed · 1 N/A", tables escaped (`|`, backslash, line breaks), `<` → `&lt;`, a zero-width non-joiner after `@` in repository text (not in the tester's summary), *Added by the tester*, the environment and target, the summary comment's short history, capped at `POSTED_BODY_MAX` with "… and N more steps".
- [ ] `submit.ts`: preview (warnings, `previewHash` = SHA-256 of the canonical JSON, the tested and head commits included, so acknowledging a moved head is tied to the head the user saw; a preview lasts `PREVIEW_TTL_MS`), post in order review → comment → check run or status, each part recorded as it succeeds, `partial` with its error, retry posting only the missing parts, PREVIEW_REQUIRED and REVIEW_STALE.
- [ ] `timeline.ts`: `reviewSignOff` with `ReviewSignOffData` when the session has a Project.
- [ ] `handlers/*.ts`: replace the four stub files.
- [ ] Store: migration `0NN-review.sql` (`review_sessions`, `review_results`, `review_submissions` as §3.3 writes them plus the posted bodies and summary, so **Retry the rest** survives a core restart; the unique index of §2 item 7); `store/sqlite/review-{sessions,results,submissions}.ts`; pruning 90 days after a pull request closes (checked on refresh).

### 5.2 Tests (write first)

- [ ] `packages/core/src/applets/review/__tests__/{repository,checklists,sessions,markdown,submit,timeline}.test.ts` with an in-memory `GitHubApi`, the cases spec §5.2 lists for 14.3.
- [ ] `test/contract/review.contract.ts` loses `mockOnly` once 14.2 has merged (the core target on the fake GitHub).

## 6. WP 14.5 — accounts UI

**Branch:** `wp/14.5-accounts-ui`. **Owns:** `packages/app/src/features/accounts/**`, `packages/app/test/browser/accounts.spec.ts`.

- [ ] `features/accounts/`: the sign-in dialog (§4.1: host or **GitHub Enterprise…** with host and client ID, **Keep me signed in only until I quit** pre-ticked when `app.info().secretStorage.weak`, the user code in Geist Mono 20 px with **Copy** and **Open GitHub**, the waiting line, success; **Use a token instead** with the scopes listed); Settings → Accounts (host, login, sign-in kind, expiry, **Test**, **Sign out**, **Sign in to GitHub**); commands `accounts.signIn { host? }` and `accounts.manage`; the status bar item "Signed in as @ana · github.com".
- [ ] Tests: `features/accounts/__tests__/*.test.ts` (each dialog state from `accounts.signIn.changed`, denied, expired, failed with its error, cancel on close); `test/browser/accounts.spec.ts` against `?scenario=review-empty` (device code, token path, sign-out) — §4.3's `accounts.*` test ids.

## 7. WP 14.6 — applet UI

**Branch:** `wp/14.6-review-ui`. **Owns:** `packages/app/src/applets/review/**`, `packages/app/test/browser/review.spec.ts`, `packages/app/test/browser/a11y/keyboard-review.spec.ts`, `e2e/pages/review.ts`, `e2e/specs/review.spec.ts`. **May touch:** `e2e/pages/index.ts`, the settings coverage test (drop the `review.refreshMinutes` gap).

- [ ] `applet.ts`: id `review`, title from `appletTitle('review')`, Lucide `ClipboardCheck`, rail order 4 (⌥⌘4 / Ctrl+Alt+4, coordinator note), feature `pulls` as the welcome view.
- [ ] `features/pulls/`: the sidebar (repository picker, account chip, refresh, filter control, the virtualised `listbox` with soft pills), the session panel (header, URL target bar, checklist with the radio groups and keys P/F/B/N, notes, **+ Add a step**), the banners (head moved with **Start over at …**; invalid checklist file), the finish dialog (verdicts with `verdictBlocks()` reasons, summary, warnings, the three preview tabs as text, **Post** / "Post for … anyway", links, **Retry the rest**), the empty states of §4.2, polling every `review.refreshMinutes` and on focus, Settings → `review` with `review.refreshMinutes`, commands of §4.1.
- [ ] Tests: `features/pulls/__tests__/*.test.ts` (step-row keys, verdict availability, warnings, banners); `test/browser/review.spec.ts` against `?scenario=review` and `review-empty` (filters, open a PR, test at a URL, keyboard walk, each verdict, previews, own PR → Comment only, stale banner on #132, partial and retry on #131, every empty state, light and dark screenshots); `a11y/keyboard-review.spec.ts`; e2e `e2e/specs/review.spec.ts` with `e2e/pages/review.ts`, the seven cases of spec §5.2 (written, not run).

## 8. WP 14.7 — Run locally through `sites`

**Branch:** `wp/14.7-run-locally`. **Owns:** the site target in `packages/app/src/applets/review/features/pulls/`, its browser cases, `e2e/specs/review-run-locally.spec.ts`.

- [ ] **Run locally** only when the `sites.runBranch` command is registered; it runs the hand-off with `{ projectId, environmentKey?, payload: { branch: 'pr-<n>', remoteRef: 'refs/pull/<n>/head', pullRequest: { number, author, fork } } }` and sets the session's target to `{ kind: 'site', branch: 'pr-<n>', siteId: null }`.
- [ ] Follows `sites.branches.progress` / `.finished` (its window's), `sites.state` and `sites.changed`; reads `sites.branches.get` for the site; fills `siteId`; shows the URL, **Open site** and **Open in {applet.sites}** (`sites.openSite`); a failed step with **Open in {applet.sites}**; **Open folder as Project…** without a Project; "Start over at …" when `branch.head.sha` differs from the tested commit.
- [ ] Tests: browser cases against `sites`' mock (a branch named `fail-<step>` fails at that step); `e2e/specs/review-run-locally.spec.ts` (spec §5.2, written, not run).

## 9. Done for Phase 1

Every Phase 1 acceptance test of spec §5 passes in the daily dev run; the maintainer's manual check (§5.4) posts an approval a protected branch accepts. Until the GitHub App is registered, Phase 1 is tested with the token fallback and the fake GitHub; the device flow runs against the fake.

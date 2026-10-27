# `review` Phase 3: next level — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Write each task's tests first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** plan only. No code until the coordinator approves it. RV9 (the review window) and Q15 (the image hand-off) are the maintainer's; both are questions in §8 with a recommended default.

**Goal:** `review` Phase 3 (design §2.3 and §6's Phase 3 table, 14.14 to 14.18):
- **14.15, the review window** (RV9): a {brand} window that shows the site under test and captures screenshots, console and network itself, with every connection it makes judged by the egress gate;
- **14.17, role modes:** exploratory sessions for QA (charter, timer, notes, a wrap-up posted to the pull request), a design overlay of a local image on the running site, plain-language steps for product managers, and the seam where AI-suggested steps will plug in (never auto-approving);
- **14.18, GitLab:** merge requests, approvals, notes, commit statuses and external status checks, signed in through GitLab's device authorization grant or a token;
- **the gate across a range:** every pull request merged since the last deploy, not only the one that produced the deployed commit;
- **the image hand-off** (Q15): `review`'s side of "CI builds an image per head, the tester runs it through `sites`", and the exact list `sites` must add;
- **14.16, personas and base vs branch side by side:** `review`'s side, and what `sites` must add;
- **14.14, findings:** not built here. §3.8 lists what `review` needs from the capture and snapshot specs.

**Architecture:**
- **Contract:** one additive PR first, 2.33.0 (`dev` is at 2.32.0), with the mock and the contract cases, as Phase 2's PR 1 did. Its 02 §5 note is §5.aj. The image target and personas wait for their own small contract PR once Q15 is answered and `sites` has named its side (§3.5, §3.6).
- **The review window** is a main-process window with one sandboxed view of the site: its own in-memory session partition, no preload, and every request sent through a loopback proxy in the core that asks the egress gate (§3.1). The app window's session panel drives it; main reports back over `MAIN_EVENTS`.
- **GitLab** is a second implementation of the provider interface `review` already uses (`github/api.ts`), chosen by the account's kind. The accounts service learns per-kind endpoints, headers and rate-limit headers (§3.3).
- **The range** extends Phase 2's gate: `ReleaseGateRequest` gains an optional `since`, which deploy fills with the commit live on the environment; the provider checks every pull request in between and stays fail-safe (§3.4).

**Tech stack:**
- TypeScript, zod 4, Vue 3 with the `Common*` wrappers, Vitest, the contract harness, Playwright browser specs against the mock.
- Electron's `WebContentsView`, `session.fromPartition`, `session.setProxy` and `webContents.debugger` (the Chrome DevTools Protocol, 1.3), all in Electron 44.
- `node:net` and `node:http` inside `packages/egress` only, for the window's proxy.
- **No new dependency.**

**Spec and inputs:**
- `docs/superpowers/specs/2026-10-20-review-applet-design.md`, all of it, especially §2.3, §3.2, §3.7, §3.10 and §8 (RV9);
- `.superpowers/plans/2026-10-24-review-phase-2.md` and every review section of `briefs/review-phase2-plan.md`. Their rules hold here (§4.2 maps them);
- the `sites` design §9 and `.superpowers/plans/2026-10-24-sites-phase-3.md` (§3.7 for 13.19 and 13.20);
- `packages/core/src/{accounts,gates}/**`, `packages/core/src/applets/review/**`, `packages/egress/**`, `apps/desktop/src/main/{security,egress,windows}.ts`.

## Global constraints

- **Writing names:**
  - Never write the product name or an applet's display name. Code uses `@suite/brand`. Text writes `{brand}` and `{applet.review}`. Below, `<exe>` stands for `brand.executableName`.
  - Every user-facing string goes in the owning feature's `locales/en.json`. Text that names a pull request has a GitLab variant ("merge request").
- **UI:** `Common*` wrappers only; a `data-testid` on every interactive element; Phase 1 and 2 test ids unchanged; text from a code host or a site renders as text nodes only, never `v-html`.
- **Contracts are frozen** in feature branches. Everything in §6 lands in PR 1.
- **The Phase 2 rules, unchanged** (briefs/review-phase2-plan.md):
  - what is posted is exactly what was previewed: a hash binds every post to what was rendered;
  - only writers' approvals count: on GitHub `OWNER`, `MEMBER` or `COLLABORATOR`, never a bot; on GitLab a Developer or higher, never a bot;
  - nothing is posted to a code host without the user's press;
  - a deep link opens a view and reads; it never writes;
  - tokens stay in the core (the accounts service).
- **The review window:**
  - nothing it loads reaches a host the user hasn't allowed, loopback included (§3.1.4);
  - it never reaches the app's own pages, a preload, the core, `file:` or a secret;
  - nothing it captures leaves the machine unless the user exports or copies it.
- **AI:** suggestions are offered one at a time and added by the user's press; they never set a result, choose a verdict or post anything.
- **Checks and e2e:**
  - workers run only the test files they write or change, and lint only their changed files;
  - e2e specs are written, never run, in a feature branch.
- **Each PR before it opens:**
  - the `designing-solid-dry` and `reviewing-for-security` skills on the diff;
  - §4.1's rows answered with file:line;
  - a Conventional Commits title that lists the requirement ids (§9).

## Review focus

The inputs most likely to bite a user that no task's happy path exercises. Each has a test in the PR that owns it.

1. **A hostile page in the review window** (a fork's pull request):
   - it navigates to `file:///etc/passwd`, the app's `index.html`, the Vite dev server's origin, `devtools://` or `javascript:`;
   - it fetches `http://127.0.0.1:3306`, Mailpit's `127.0.0.1:8025` or another branch site's port;
   - it opens a popup, starts a download, asks for the camera, the clipboard or a USB device;
   - it opens a WebRTC connection to a STUN server;
   - it prints a 50 MB console line in a loop.

   Each is refused, and each refusal says why in the window's strip. Main's memory stays bounded. Owner: PR 7 (`review-window.test.ts`, `browse-proxy.test.ts`).
2. **An allowed public host that resolves to 127.0.0.1** (DNS rebinding). The proxy refuses a loopback, link-local or private address for a name that isn't itself loopback. Owner: PR 7, `browse-proxy.test.ts`.
3. **Secrets in what a capture sees:** a URL with `?token=…`, a console line with `Bearer eyJ…`, a request with `Authorization` and cookies. The stored capture holds the path, the query's keys with values elided, no header but `content-type`, and console text with secret-looking runs replaced. Owner: PR 8, `capture-redact.test.ts`.
4. **A GitLab project in a subgroup**, `gitlab.acme.dev/web/shop/storefront`, with a branch named `feature/a%2F..%2Fb`. The project path is sent encoded, never decoded into a dot segment, and the branch is refused by `isRefName` before any request. Owner: PR 2 (`host-calls.test.ts`), PR 4.
5. **A GitLab refresh that races a quit.** GitLab rotates the refresh token on each use. Two windows refresh at once, and the core stops right after the answer. Single-flight keeps one refresh; the new pair is written in one vault write before any request uses it; a refused refresh marks the account expired instead of retrying with the old token. Owner: PR 2, `refresh.test.ts`.
6. **A range with a direct push, a rebase-merged pull request and a pull request merged without a sign-off** since the last deploy. The gate says which, and its state isn't `approved`. With deploy unable to say what is live, a `required` gate answers `unknown`. Owner: PR 5, `range.test.ts`.
7. **An exploratory note with `@acme/qa ![x](https://evil) #12`.** The wrap-up posts it as plain text: mention, image and reference neutralised, as Phase 2's `markdown.ts` does. Owner: PR 9, `explore.test.ts`.

---

## 1. C4 re-check of the design against `dev` (5b29fa41, 2.32.0)

### 1.1 What `dev` has that Phase 3 builds on

| Design item | On `dev` | Where |
|---|---|---|
| Phase 1 and Phase 2 (14.1–14.13) | merged, with the review fixes of #296, #301, #302, #303 and #305 | `packages/{contracts,core,mock-core,app}/src/applets/review/**`, `packages/core/src/gates/**` |
| Account kinds | `ACCOUNT_KINDS = ['github']` | `contracts/src/accounts.ts:10`. The table has no CHECK on `kind` (`010-accounts.sql:6`), so `gitlab` needs no migration |
| Host endpoints | keyed by host only, GitHub's shapes | `accounts/hosts.ts:47` (`hostEndpoints(host)`), `:76` (`defaultClientId`) |
| Request headers | GitHub's (`application/vnd.github+json`, `X-GitHub-Api-Version`) | `accounts/host-calls.ts:84-94` |
| API paths | refuse `%2F` and `%2E` | `accounts/host-calls.ts:30-38` (`checkPath`). GitLab names a project and a file by their encoded path, so it needs `%2F` (§3.3.3) |
| Rate-limit headers | `x-ratelimit-*` only | `accounts/http.ts:117` (`rateLimitOf`). GitLab sends `RateLimit-Remaining` and `RateLimit-Reset` |
| Sign-out | deletes tokens and rules; can't revoke on GitHub | `accounts/service.ts:107-113` (`forget`) |
| Which account a repository uses | always `github` | `applets/review/deps.ts:43` (`requireAccount`) |
| The provider interface | `GitHubApi`, GitHub-shaped | `applets/review/github/api.ts`: check runs and App identity, installations, rulesets, search. The design's "a GitLab provider implements the same shape" (§3.7) fits only in part (§1.2 item 2) |
| `RepoRef.owner` | one segment, no `/` | `contracts/.../review/repos.ts:17`. GitLab projects live in nested groups |
| `parseRepoText`, `parsePullText`, `ReviewSectionSchema.repository` | GitHub URL and `owner/name` forms; exactly `host/owner/name` | `repos.ts:53-95`, `checklists.ts:102-106` |
| The release-gate request | one commit: `{ projectId, environmentKey, ref }` | `contracts/src/gates.ts:28-32`; deploy asks about the commit it ships (`deploy/gates.ts:79-93`) |
| What is live on an environment | the Server's history (`DeployHistoryEntry.sha`), any machine's runs | `contracts/.../deploy/targets.ts:124`; deploy reads it for `wasLive` (`deploy/gates.ts:57`) |
| Window hardening | every web contents: navigation prevented, popups denied, webviews refused | `apps/desktop/src/main/security.ts:24-33`. A browsing view needs its own handlers and an exception here |
| Permission handlers | on the default session only | `security.ts:18-23`, `security-policy.ts:16` |
| Main's egress filter | default session: cancels anything that isn't loopback; updater session: the update hosts | `apps/desktop/src/main/egress.ts:203-225`. Loopback passes unlisted |
| The app's own pages | `file://…/renderer/index.html`; in development the Vite dev server on loopback | `apps/desktop/src/main/index.ts:265-267` |
| Main → core events | supported by the RPC; none defined | `contracts/src/main.ts:119` (`MAIN_EVENTS = {}`), `rpc/src/typed.ts:77` |
| `WebContentsView`, `session.setProxy`, `webContents.debugger` | used nowhere | — |
| `EgressSource` kinds | `connection`, `server`, `account`, `provider`, `download`, `update`, `tunnel`, `site` | `contracts/src/egress.ts:12-21`. Nothing names a browsing window |
| Evidence | images only (PNG, JPEG, WebP), 50 per session, 2 GiB in all | `contracts/.../review/evidence.ts:12-22`, `017-review-phase2.sql:19` |
| Submission records | `checkRun`, `status` or `none` | `012-review.sql:51` |
| `brand.json` `github` | `appClientId` only (empty); no `appId`, `appSlug`, no `gitlab` | `packages/brand/brand.json:34-36` |
| Pull request refs in `sites` | `refs/pull/<n>/head` and `refs/heads/*`; untrusted when `refs/pull/` | `contracts/.../sites/branches.ts:151-157`, `:174-178` |
| Personas, image sites in `sites` | none | the `sites` design and its Phase 3 plan name neither |
| Capture and snapshot services | no spec | `sites` Phase 3 plan §3.7 lists `sites`' needs |
| `review.openFinding` | provisional, `{ findingId }` | `contracts/src/handoffs.ts:181-186` |
| A suite MCP server | none | no package; 14.14's "exported over the suite MCP server" waits for it too |
| Store migrations | up to `018-deploy-gates.sql`; `sites` Phase 3 PR 6 reserves the next one | `core/src/store/migrations/` |
| `CONTRACT_VERSION` | 2.32.0; 02 §5's last note is §5.ai | `contracts/src/version.ts:5`. PR 1 takes 2.33.0 and §5.aj, or the next free ones when it opens |

### 1.2 What the design gets wrong, or leaves open, against `dev`

1. **RV9 is undecided** (§8: "an instrumented review window decided in Phase 3"). §3.1 designs it and Q1 asks.
2. **"A Phase 3 GitLab provider implements the same shape"** (§3.7). `AccountsApi` fits once it knows the kind (endpoints, headers, rate-limit headers, encoded paths). `GitHubApi` fits in part:

   | `GitHubApi` call | GitLab | Fit |
   |---|---|---|
   | `repository`, `pulls`, `pull`, `file`, `reviewRequested`, `searchRequested` | projects, merge requests (`iid` as the number), the files API, the `reviewer_username` filter | yes |
   | `findMarkedComment`, `upsertComment` | merge request notes | yes |
   | `createStatus`, `statuses` | commit statuses (`failed`, not `failure`) | yes, mapped |
   | `compare` | `repository/compare` plus `merge_base` for ancestry | yes, two calls |
   | `commitPulls` | `repository/commits/:sha/merge_requests` | yes |
   | `createReview` | **no single call**: Approve is `approve` with `sha` plus a note; Comment is a note; Request changes has no documented REST call (Q13) | mapped |
   | `reviews` | approvals carry no commit; the approver's commit comes from their own marked note (§3.3.5) | derived |
   | `branchRules`, `branch` | approval settings, protected branches, external status checks | mapped |
   | `checkRuns`, `createCheckRun`, App identity, `installedRepositories` | **none** (GitLab has no Apps); member projects stand in for installations | capabilities |

   §3.3.4 keeps the shape as the provider interface, adds `capabilities`, and adds the two calls Phase 3 needs (the range walk and external status checks).
3. **GitLab names repositories differently:** nested groups (`web/shop/storefront`), `/-/merge_requests/12` URLs, and `group/project!12` references. `RepoRef.owner`, the parsers and the project file's `repository` must accept them (§6.2).
4. **GitLab binds an approval to the head.** `POST …/approve` with `sha` fails with 409 when the head moved. "Post for 3f2a1c0 anyway" can't approve there: Approve is blocked on a moved head for GitLab (`headMoved`, §6.2).
5. **The range needs to know what is live.** Only deploy knows: its Server history. `ReleaseGateRequest` gains an optional `since`, and deploy fills it (PR 6, deploy's lane).
6. **Evidence is images only.** Captured console and network records need their own records and limits (§3.1.6).
7. **`sites` can't fetch a GitLab merge request's ref**, `refs/merge-requests/<n>/head` (§1.1). Run locally for GitLab needs it, treated as untrusted like `refs/pull/` (§6.6, PR 1 and a `sites` PR).
8. **The design's App permission note for findings as issues** (§3.2: "Issues: read and write") belongs to 14.14, which this plan doesn't build.
9. **"Personas … with `sites`"** (§2.3): signing in as a seeded user needs the application's cooperation; no file {brand} can read holds a password (the project file forbids `password` at any depth). §3.6 asks `sites` for a committed login command.

### 1.3 Edits the coordinator applies to the spec files

Section numbers are the review design's unless named otherwise.

1. **§2.3:** append "The Phase 3 plan (`.superpowers/plans/2026-10-27-review-phase-3.md`) builds 14.15, 14.17, 14.18 and the range; the image hand-off and 14.16 follow `sites`' additions (its §3.5, §3.6); 14.14 waits for the capture and snapshot specs (its §3.8)." Add the requirement table of this plan's §9 (REVIEW-18 to REVIEW-25).
2. **§3.2:** add a "GitLab" subsection: this plan's §3.3.1 host table, §3.3.2 (sign-in, scopes, token lifecycle) and §3.3.6's endpoint table.
3. **§3.3:**
   - `accounts.kind` is `'github' | 'gitlab'`;
   - `review_sessions` gains `mode` and `explore` (JSON);
   - new tables `review_notes`, `review_captures`, `review_browse_hosts` (this plan's §3.1.7, §3.2.1);
   - `review_submissions` gains `external_id` and `external_url` (GitLab's external status check, §3.3.5);
   - `ReviewSectionSchema.repository` is `host/namespace/name`, the namespace one or more groups.
4. **§3.6:** `AccountKind` is `'github' | 'gitlab'`; add this plan's §6 to the methods table with "3".
5. **§3.7:** replace "A Phase 3 GitLab provider implements the same shape behind a `HostingProvider` lookup by account kind." with this plan's §3.3.4.
6. **§3.10:** replace "The gate checks the pull request that produced the deployed commit, not every pull request merged since the last deploy (Phase 3)." with this plan's §3.4 (the range, `since`, the caps and the new reasons).
7. **§3.12:** add "GitLab accounts: `gitlab.com:443`, or the self-managed host's `:443`, for sign-in and the API (reasons `signIn`, `api`). Review windows: source `reviewWindow`, the hosts the tester allows for the window or the repository, while the window is open (the Phase 3 plan §3.1.4)."
8. **§3.13:** add "GitLab refresh tokens rotate on each use: the new pair is written before it is used, and sign-out revokes an OAuth token at GitLab. A review window's proxy credentials and a persona's login URL never reach a renderer, a log or the store."
9. **§3.14:** add "Captures (Phase 3): console and network records per step, from the review window, redacted and bounded (the Phase 3 plan §3.1.6). Not uploaded; counts only in posted text."
10. **§4.1:** add the review window strip, the exploratory panel, the mode picker and the overlay controls (this plan's §3.1.8, §3.2) and their test ids (§3.9).
11. **§5.3:** name this plan's test files (§7).
12. **§6, Phase 3 table:** replace with this plan's §7 PR table; 14.14 waits for the two specs; 14.16 waits for 14.15 and `sites`' personas (§3.6).
13. **§7:** add the GitLab.com OAuth application (Q11) and the GitLab facts of Q20 to the maintainer's list.
14. **§8:** RV9 becomes this plan's Q1 decision; add RV15 (hosts beyond the target, Q2), RV16 (the GitLab record, Q12), RV17 (the range, Q17), RV18 (personas, Q16).
15. **The `sites` design:** §9.1 step 1 accepts `refs/merge-requests/<n>/head`, untrusted like `refs/pull/`; §4.3 and §9 gain the persona and image items of this plan's §3.5 and §3.6, if `sites` accepts them in its own review.
16. **02-contracts §5:** §5.aj for 2.33.0, which the coordinator writes once PR 1 is open.

## 2. Builder's choices

1. **PR 1 carries the mock and the contract cases** (Phase 2 choice 1). A case for a core that isn't built is `mockOnly: '<PR>'`; the core PR drops the tag.
2. **The review window is driven from the app window.** Its address, Back, Forward, Reload, Capture, the blocked-host list and the overlay controls sit in the session panel's target bar, which already talks to the core. The window itself shows only the site. So no trusted UI shares a window with untrusted content, and no new renderer entry is needed.
3. **The proxy, not a request filter, is what enforces the window's egress.** A `webRequest` filter misses connections Chromium opens without a request (preconnect, WebRTC); a proxy sees every connection of the partition (§3.1.4). The filter stays, for quick refusals of schemes and for the strip's notices.
4. **The proxy runs in the core,** on the egress gate the core already has, so its uses land in the core's ledger with no merging. It moves to a worker only if profiling shows the core thread suffers.
5. **Capture uses the DevTools Protocol from main,** never a script in the page: the page can't see or tamper with it.
6. **Captures are their own records,** not evidence rows: evidence stays images, with its proven sniff and strip.
7. **The overlay image is held in memory** for the window's life. It is the designer's file, picked again after a restart; it is never stored or posted.
8. **The provider interface keeps `GitHubApi`'s shape** (renamed `HostingApi`, with `GitHubApi` as an alias), plus `kind` and `capabilities` (§3.3.4). The services branch on capabilities, never on `kind`.
9. **One function per pull request decides its gate state** (`pullVerdict`, split out of `approvals.ts`), so the single-commit gate and the range can't disagree (Phase 2 choice 15).
10. **Exploratory wrap-ups are comments only:** no review, no check, no status, no approval. A `neutral` QA check would replace another tester's success (§3.2.1).
11. **No contract for AI now.** WP 5.16's contract adds `review.steps.suggest` when the provider layer exists; this plan fixes the seam and its rules (§3.2.4).
12. **The image target and personas get their own small contract PR** after `sites` names its side, so `review` never names a `sites` type first (design preamble).

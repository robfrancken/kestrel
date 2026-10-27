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

## 3. Design

### 3.1 The review window (14.15, REVIEW-18, RV9)

#### 3.1.1 What the tester sees

- The target bar gains **Open in review window** when the session has a ready site (its router URL) or a URL target (`https:`, or `http:` on loopback). The window opens beside the app window, titled "acme/shop #128 · Review window". It shows only the site.
- The session panel's target bar shows a strip while the window is open (choice 2):
  - the address (the current URL, query values elided) with **Go**, **Back**, **Forward**, **Reload**;
  - **Capture** (also ⇧⌘S / Ctrl+Shift+S in the review window), which captures for the focused step, or the first unanswered one;
  - **Blocked (3)**: the hosts the page tried to reach, each with **Allow for this window** and **Always allow for acme/shop**;
  - in design mode, the overlay controls (§3.2.2);
  - **Close**.
- A step row's thumbnails gain a badge for a capture ("console 2 · network 1"), which opens the capture viewer: a **Console** tab (level, text, source path and line) and a **Network** tab (method, path, status, type, size, time; failed and blocked requests marked), with **Copy** for each as text.
- One review window per session at a time (personas, §3.6, add one per persona).

#### 3.1.2 Processes and views

- **Main** (`apps/desktop/src/main/review-window.ts`) owns the window: a `BrowserWindow` with no content of its own, holding one `WebContentsView` for the site (two for side by side, §3.6). It isn't a `WindowManager` window, so every IPC handler already refuses its contents (`ipc.ts:27` checks `windowFor(event.sender)`); PR 7 adds a test.
- Each site view is its own sandboxed renderer process (another partition and origin than any app window, so Chromium never shares a process with the app).
- **Its session** is `session.fromPartition('review-<browserId>')`: no `persist:` prefix, so cookies, storage and cache live in memory and go with the window. Closing the window also calls `clearStorageData()` on it.
- **The core** owns the state: which session the window serves, which window opened it (only that window drives it, NOT_FOUND otherwise, as sign-ins do), its allow lists, its proxy credentials and its blocked hosts (at most 50, with counts). Closing the app window that opened it closes it (`releaseOrigin`).

#### 3.1.3 The site view: preferences, handlers and CSP

**`webPreferences`:** `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `nodeIntegrationInSubFrames: false`, `nodeIntegrationInWorker: false`, `webviewTag: false`, **no `preload`**, `partition`, `webSecurity: true`, `allowRunningInsecureContent: false`, `safeDialogs: true`, `navigateOnDragDrop: false`, `spellcheck: false`, `autoplayPolicy: 'document-user-activation-required'`, `devTools: true` (Q4: the site's own DevTools; they inspect the site only).

**On the site's contents:**
- `will-navigate`, `will-frame-navigate`, `will-redirect`: only `http:` and `https:` URLs the window's lists cover (§3.1.4); never the dev server's origin. A refusal emits `blocked`.
- `setWindowOpenHandler`: a popup to a covered URL navigates the same view; anything else is denied, and the strip offers **Open in browser** for an `https:` URL (through `openExternal`, as links do today).
- `will-download`: cancelled, with a notice (Q5).
- `login`: the proxy's challenge is answered with the window's credentials; a site's own HTTP authentication is cancelled, with "This site asks for a password: open it in your browser" (Q5).
- `certificate-error`: never trusted. A `.test` site with `sites`' local CA works when the user trusted the CA (`sites` Phase 3), through the OS.
- `render-process-gone` and `unresponsive`: `crashed`, with **Reload**.
- `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')`: WebRTC can't send UDP past the proxy (the ledger has no UDP).

**On its session:** `setPermissionRequestHandler` and `setPermissionCheckHandler` deny everything (camera, microphone, geolocation, notifications, clipboard read, MIDI, HID, serial, USB, Bluetooth, display capture, fullscreen); `setDevicePermissionHandler` denies; `setDisplayMediaRequestHandler` denies; the `select-*-device` events choose none; the spell checker is off; `setProxy` (§3.1.4); a `webRequest.onBeforeRequest` filter (§3.1.4).

**`security.ts`:** `hardenWebContents` keeps refusing navigation, popups and webviews for every other contents. It skips only contents the review controller registered (`isReviewSite(contents)`), whose handlers are the ones above. One function decides, with a test.

**CSP:**
- The site view runs the site's own CSP. {brand} adds none and strips none: no `onHeadersReceived` rewriting.
- The renderer CSP (`shared/csp.ts`) is unchanged: app windows still load nothing remote, and no app window shows site content.
- The overlay page (§3.2.2), the only {brand} page in a review window, has `default-src 'none'; img-src data:; style-src 'unsafe-inline'`.

#### 3.1.4 Egress: every connection through the gate

**The proxy** (`packages/egress/src/browse/proxy.ts`, choice 3 and 4):
- An HTTP proxy on `127.0.0.1:<random port>`, in the core, started with the first review window and stopped with the last.
- **Per window:** a credential (32 random bytes, sent by Chromium as `Proxy-Authorization: Basic`, compared in constant time); its loopback origins; its egress source `{ kind: 'reviewWindow', id: browserId }`.
- **Requests:** `CONNECT host:port` (https, wss) and absolute-form `http://host:port/…` (http, ws), parsed strictly (a host name or IP literal, a port from 1 to 65535). Anything else is a 400.
- **Loopback targets** (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`; `*.localhost` pinned to 127.0.0.1, as the gate's fetch pins `localhost`): allowed only for the window's loopback origins, by default the target's (the router's `pr-128.shop.localhost:8180`, or the URL target's host and port). The tester can add another, and the strip warns for a port that looks like a service (3306, 5432, 6379, 8025, 11211, 27017): "This looks like a database or service, not a site". The dev server's origin is never allowed.
- **Other hosts:** `https` only (plain `http` never leaves the machine, as for the gate's fetch). The proxy asks `gate.check({ host, port, protocol: 'https' }, purpose)`, resolves the name itself, and refuses when any address is loopback, link-local, private (RFC 1918, ULA, CGNAT) or unspecified, so an allowed name can't be rebound to this machine or the LAN (review focus 2). A staging server on the LAN is allowed by its IP literal instead. Then it records the use (`gate.noteUse`) and connects to the address it checked.
- **Limits:** 256 open sockets per window, 5 minutes idle, all destroyed when the window closes. Hop-by-hop headers (`Proxy-Authorization`, `Proxy-Connection`) are stripped from forwarded http requests.
- **Logs:** nothing about a request (no URL, path or header). The ledger lists host and port, as for every source.

**Main sets** `ses.setProxy({ proxyRules: 'http=127.0.0.1:<port>;https=127.0.0.1:<port>', proxyBypassRules: '<-loopback>' })`. `<-loopback>` removes Chromium's own loopback bypass, so the site's loopback requests reach the proxy too. Chromium resolves no proxied name itself; it may still look a name up in advance (DNS prefetch), but it opens no connection outside the proxy.

**Main's filter** on the partition (`webRequest.onBeforeRequest`) cancels `file:`, `chrome:`, `devtools:`, the dev server's origin and hosts outside the window's lists, and emits `blocked { host, port }` for the strip. It passes `data:` and `blob:`. It is the quick path for notices; the proxy is what enforces.

**Rules:** the core registers `gate.allowFor({ kind: 'reviewWindow', id }, hosts, { applet: 'review', reason: 'browse' })`, one `{ host, port, protocol: 'https' }` per host allowed for the window or remembered for the repository (Q2), and revokes them when the window closes. Loopback origins aren't gate rules (the gate always allows loopback); they live in the proxy and the filter.

**Remembered hosts** are per repository, in `review_browse_hosts`, listed in Settings → `review` with **Remove** (`review.browser.forget`), and in Settings → Network as "Review window (acme/shop #128)" while a window is open.

#### 3.1.5 Never the app's pages, never a secret

- **No preload:** no `window.suite`, no `ipcRenderer`, no port to the core. The core listens on no socket.
- **No app pages:** `file:` is refused by navigation, the filter and the proxy; the dev server's origin is refused by all three; the app registers no custom scheme.
- **Its own partition:** no cookie, storage or cache shared with an app window or another review window.
- **No account token:** the window has an empty cookie jar, and its requests carry nothing from the accounts service. A link to GitHub or GitLab from the site is blocked unless allowed, and **Open in browser** sends it to the user's own browser.
- **No local service by default:** only the target's loopback origin (above).
- **The capture is main's,** through the DevTools Protocol (choice 5). The page can't reach the debugger. Main evaluates nothing in the page's world; the overlay's scroll reading runs in an isolated world main creates (§3.2.2).
- **A persona's login URL** (§3.6) goes core → main → the view, never to a renderer; events report URLs with query values elided.
- **The proxy credentials** go core → main, never to a renderer or a log.

#### 3.1.6 Capture: what is kept, redacted and bounded

**In main**, per site view, since the window opened or the last capture:
- two ring buffers, console (at most 2,000 entries) and network (at most 2,000 requests), each entry capped as it arrives (text 2,000 characters, URL 2,048); what falls out is counted in `dropped`, so a page that logs in a loop can't grow main's memory (review focus 1);
- DevTools Protocol events: `Runtime.consoleAPICalled` and `Runtime.exceptionThrown` (the message and its top frame's URL and line), `Log.entryAdded` (the browser's own errors: CSP violations, failed loads), and `Network.requestWillBeSent`, `responseReceived`, `loadingFinished` and `loadingFailed` (method, URL, type, status, MIME type, size, timing, error text, blocked reason);
- **never** enabled: response bodies, post data, request or response headers (only the response's `content-type` is read), cookies, WebSocket frames, `Fetch` interception.

**`main.reviewWindow.capture { browserId }`** returns `{ png (base64, ≤ 10 MiB), url, title, console, network, dropped }` and clears the buffers. The PNG is `webContents.capturePage()` of the visible viewport.

**In the core** (`review/capture/**`, PR 8):
1. The answer is parsed with the contract's bounded schemas: main is trusted, but its data came from the page.
2. **Redaction** (`capture/redact.ts`, one function):
   - URLs keep scheme, host, port and path. Each query value becomes `…` (at most 50 keys kept), the fragment and any user name go, and a path segment of 24 or more base64url or hex characters becomes `…`;
   - console text and exception messages: `Bearer <token>`, JWT-shaped strings, `key=value` and `"key": "value"` pairs whose key is secret-looking (`isSecretKeyName`), and runs of 32 or more base64 or hex characters become `[redacted]`.
3. **Caps:** at most 500 console entries and 500 requests (the newest kept, `dropped` counts the rest), at most 512 KiB of JSON.
4. **Stored:** the PNG through `review.evidence.add`'s pipeline (sniff, walk, strip), as the step's screenshot; the record in `review_captures`, linked to it.
5. **Limits:** at most 50 captures per session (`tooMany`); their bytes count toward the 2 GiB evidence total (`storageFull`).
6. **Lifecycle:** the same retention (`review.evidence.retentionDays`), moved to the new session on Update and Start over with the evidence (RV13), deleted with the session, swept at core start.

**Posted text** (PR 9 owns `markdown.ts`): counts only, per step: "1 capture: 2 console errors, 1 failed request". No URL, console line or path is posted (RV6).

**Export** (PR 8 extends `evidence/export.ts`): `<nn>-<stepId>-console.txt` and `<nn>-<stepId>-network.tsv` (tabs and line breaks in fields replaced), listed in `report.md`.

#### 3.1.7 Records

Migration (PR 8, the next free number):
```
review_captures(id TEXT PRIMARY KEY (uuid), session_id → review_sessions(id) ON DELETE CASCADE, step_id,
  evidence_id → review_evidence(id) ON DELETE SET NULL, commit_sha, url, console JSON, network JSON,
  console_count, error_count, request_count, failed_count, dropped_console, dropped_network, bytes, created_at)
review_browse_hosts(repo_host, owner, name, host, port, created_at, PRIMARY KEY (repo_host, owner, name, host, port))
```

#### 3.1.8 The calls

| Step | Call |
|---|---|
| Open | renderer → `review.browser.open { sessionId }` → the core checks the session and its target URL (`http:` on loopback, or `https:`), builds the window's lists, starts the proxy, registers the rules → `main.reviewWindow.open { browserId, ownerWindowId, title, url, proxy: { port, username, password }, loopback, hosts }` |
| Drive | `review.browser.navigate { browserId, to: { url } \| 'back' \| 'forward' \| 'reload' }`; a typed URL is `http:`/`https:` with no user name, ≤ 2,048, and must be covered or it is refused with the host to allow |
| Allow | `review.browser.allow { browserId, host, port, remember }`; `review.browser.hosts { repository }`; `review.browser.forget { repository, host, port }` |
| Capture | `review.browser.capture { browserId, stepId }` → `main.reviewWindow.capture` → `{ evidence, capture }` |
| Close | `review.browser.close { browserId }`; `review.browser.list {}` (the asking window's) |
| Main → core | the event `main.reviewWindow.changed { browserId, reason: 'navigated' \| 'blocked' \| 'captureRequested' \| 'closed' \| 'crashed', url?, host?, port? }` |
| Core → renderer | `review.browser.changed`, the same to the opening window, with query values elided |

### 3.2 Role modes (14.17)

#### 3.2.1 Exploratory sessions for QA (REVIEW-19)

- **Start:** the checklist picker gains *Exploratory session…*: a charter (1–2,000 characters, "Explore refunds with partial payments to find rounding errors") and a time box (15, 30, 45, 60, 90 or 120 minutes): `ChecklistChoice { kind: 'explore', charter, minutes }`. The session has one fixed step, `charter`, which holds its screenshots and captures; it has no Pass/Fail rows.
- **Timer:** `review.explore.timer { sessionId, action: 'start' | 'pause' | 'resume' }` → `ExploreState { charter, minutes, runningSince | null, elapsedMs }`. The core keeps it, so two windows agree. At the time box the panel says "Time's up: wrap up when you're ready" and keeps counting ("+4 min"). Nothing happens by itself.
- **Notes:** `review.notes.add { sessionId, kind: 'bug' | 'question' | 'idea' | 'note', text (1–4,000), evidenceId? }` → `ReviewNote { id, sessionId, kind, text, evidenceId, at, elapsedMs }`; `.update`, `.remove`, `.list`; at most 200 per session. Keys: `N` new note, `1`–`4` its kind.
- **Wrap-up:** `review.explore.preview { sessionId, summary (≤ 4,000) }` → `{ previewHash, comment }`; `review.explore.post { sessionId, previewHash }` → `{ comment: { id, url } }`, or PREVIEW_REQUIRED, as sign-offs.
  - The comment: "Exploratory session · 45 of 60 min · 3f2a1c0 (base main) · <target>", the charter, the notes grouped (Bugs, Questions, Ideas, Notes) with their times, evidence and capture counts, and the summary. Escaped as Phase 2's posted text (mentions, links, images and `#123` references neutralised; review focus 7), capped below 65,536 characters.
  - One comment per session, marked `<!-- suite:review-explore v1 session=<id> -->`; a second wrap-up of the session updates it (found by marker and login, as the summary comment is).
  - **Only the comment** (choice 10, Q8): no review, no check run, no status, no approval, no timeline entry. The session becomes `submitted`.
- **Start over** supersedes the session and moves its evidence, captures and notes, labelled with their commit (RV13). **Update** isn't offered: there are no steps to carry.
- **Records** (PR 9's migration): `review_sessions.explore` (JSON `{ charter, minutes, runningSince, elapsedMs }`), `review_notes(id, session_id → … ON DELETE CASCADE, kind, text, evidence_id → review_evidence(id) ON DELETE SET NULL, at, elapsed_ms)`.

#### 3.2.2 Design: an overlay of a local image on the running site (REVIEW-20)

- In design mode with a review window open, **Overlay a mock-up…** picks a local image (PNG, JPEG or WebP, through a file input) → `review.browser.overlay { browserId, image: base64, opacity (0.1–0.9), offset: { x, y } (−4,096 to 4,096), follow }` (or `{ browserId, off: true }`).
- The core runs Phase 2's `sniff` and `strip` on it (type by bytes, the full walk, the pixel caps), stores nothing, and sends `main.reviewWindow.overlay` (choice 7).
- **Main** shows it in a child `BrowserWindow` of the review window: frameless, transparent, `focusable: false`, no shadow, `setIgnoreMouseEvents(true)` so clicks and scrolling reach the site below, its bounds following the site view's. It loads `overlay.html` from the app bundle (CSP above) with a two-message preload (`set`, `offset`). It shows only {brand}'s page, never the site's.
- **`follow`** keeps the image aligned with the page as it scrolls: main reads `scrollX` and `scrollY` through the DevTools Protocol in an isolated world it creates (`Page.createIsolatedWorld`), 20 times a second while the overlay is on, so the page can't fake its position.
- **Controls in the strip:** opacity, nudge (arrow keys; ⇧ for 10 px), **Difference** (`mix-blend-mode: difference`), show and hide (`O`), remove.
- The image stays in core memory (to re-send after a reload) and the overlay page. It is never stored, posted or shown to the site.

#### 3.2.3 Product mode and roles (REVIEW-21)

- **Roles in the project file:** a checklist and a step may carry `roles: ('qa' | 'design' | 'product')[]` (1–3, unique). A step without `roles` takes its checklist's; with neither, it is for everyone.
- **Mode:** `review.sessions.start` gains `mode?: 'qa' | 'design' | 'product'` (default: the setting `review.mode`, `qa`). The session's checklist snapshot keeps the steps for that mode, so Approve's rules are unchanged: every step in the session answered. Another mode means **Start over**.
- **A session that left steps out never posts the check as passed:** with any step left out, the sign-off posts the review and the comment, and the record is skipped (`record_kind: 'none'`), with the finish warning `partialChecklist` ("3 steps for QA weren't in this session, so no QA check is posted"). Otherwise a product manager's Approve would satisfy a required QA check that nobody ran. A checklist with its own `check` ("Design") whose steps all match the mode posts its check as usual.
- **Product mode's panel:** plain words for the results ("Works", "Doesn't work", "Couldn't check", "Not relevant", which are pass, fail, blocked and N/A), step details open, no SHAs, paths or target menus, the finish dialog in plain words with the same preview tabs. Posted text says "Tested in product mode".
- **Design mode** puts design steps first and shows the overlay controls.

#### 3.2.4 The AI seam (no contract now; choice 11)

- `packages/core/src/applets/review/suggest.ts` declares the interface and nothing else:
  ```ts
  export interface StepSuggestion { title: string; detail: string | null }
  export interface StepSuggester {
    suggest(
      input: { title: string; body: string; files: string[]; steps: string[] },
      signal: AbortSignal,
    ): Promise<StepSuggestion[]>;
  }
  ```
  WP 5.16 registers an implementation (its `core/src/ai/`), and its contract adds `review.steps.suggest { sessionId }`.
- **What it may see:** the pull request's title and body (≤ 8 KiB), the changed file names (≤ 300) and the session's step titles. Never code, `.env`, tokens, evidence, captures or notes. The data leaves only through 5.16's provider, under its own egress rule and consent.
- **What comes back** is untrusted: at most 10 suggestions, titles ≤ 200, details ≤ 2,000, schema-checked, shown as text.
- **The user adds each one** with **Add**, as an *Added by the tester* step marked `suggested` and posted "(suggested)". Nothing is added, answered or posted by itself.
- **Never auto-approving, by structure:** the suggester gets none of `submit`, `withdraw`, `explore.post` or the result setters; `review.submit.post` still needs the previewed hash and the user's press. A test asserts what the review service hands it.

### 3.3 GitLab (14.18, REVIEW-22)

#### 3.3.1 Hosts

| Account host | Host and port (HTTPS 443) | Reached when |
|---|---|---|
| `gitlab.com` (the default for `gitlab`) | `gitlab.com`: the device grant (`/oauth/authorize_device`, `/oauth/token`), revoke (`/oauth/revoke`), the REST API (`/api/v4`) | signing in; refreshing (access tokens last 2 hours); each API call; signing out |
| a self-managed host, e.g. `gitlab.acme.dev` | that host only, the same paths | the same |
| GitLab Dedicated, `<tenant>.gitlab-dedicated.com` | that host only | the same |

- One rule per account, `<host>:443` (reasons `signIn` and `api`, source `account`); revoked at sign-out.
- **Never contacted:** `registry.gitlab.com`, `*.gitlab-static.net` (avatars: people show as initials), uploads, any {brand} service.

#### 3.3.2 Sign-in, scopes and the token lifecycle

- **The device authorization grant** (RFC 8628; Q20 checks the GitLab versions that have it): the core POSTs `client_id` and `scope=api` to `/oauth/authorize_device` and gets `device_code`, `user_code`, `verification_uri`, `expires_in` and `interval`. It polls `/oauth/token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code`, handling `authorization_pending`, `slow_down` (5 s more), `expired_token` and `access_denied`. On success it calls `GET /api/v4/user` (`username`, `name`, `bot`). `device-flow.ts` gains the per-kind paths and grant type; the `device_code` stays in core memory as today.
- **The client ID:**
  - gitlab.com: the project's own OAuth application (non-confidential, scope `api`), in `brand.json` as `gitlab.appClientId` (the maintainer's PR, Q11; empty until registered, and then the dialog offers a custom client ID or a token);
  - self-managed and Dedicated: the organisation's own application (any user can create one there), or a token.
- **The scope is `api`.** It is the only GitLab scope that can approve, write notes and set statuses, and it lets the token do through the API whatever the user can. The sign-in dialog says so. `read_api` can't post.
- **Refresh:** 5 minutes ahead, single-flight per account, as today. GitLab rotates the refresh token on every refresh, so the core writes the new pair in one vault write before any request uses it. A refused refresh (`invalid_grant`) marks the account expired; it is never retried with the old token (review focus 5). A public client refreshes with `client_id` and the refresh token only (Q20).
- **A personal access token** (fallback): scope `api`. `GET /api/v4/personal_access_tokens/self` gives its `expires_at`, shown as the account's expiry (`Account.tokenExpiresAt`). A token whose user is a bot (a project or group access token: `GET /user` says `bot: true`) is refused: its approval never counts (Q11).
- **Sign-out** revokes an OAuth token at GitLab (`POST /oauth/revoke` with `token` and `client_id`, best effort, before the rule goes), then deletes the tokens and the rule. A pasted token is never revoked by {brand}: the user may use it elsewhere.
- `memoryOnly` and the weak Linux backend's warning work as for GitHub.

#### 3.3.3 Accounts per kind (PR 2)

- **`hostEndpoints(kind, host)`:** GitHub as today; GitLab `{ web: https://<host>, api: https://<host>/api/v4, rules: [<host>:443] }`. A test hook `useTestGitLab(url)` (loopback `http` only) and `SUITE_TEST_GITLAB_URL` in `apps/desktop/src/core-entry.ts`, as for GitHub.
- **Headers per kind:** GitLab sends `Accept: application/json`, `Authorization: Bearer <token>` and `User-Agent`, no GitHub headers.
- **`rateLimitOf(kind, headers)`:** GitLab's `RateLimit-Remaining` and `RateLimit-Reset`. Without them (many self-managed hosts) nothing is recorded, so the watcher doesn't skip the account.
- **Errors:** `hostError` reads GitLab's `message`, which is a string or an object (flattened to one line, ≤ 500); 409 maps to `INVALID_INPUT` with `data.reason: 'conflict'`, which the provider turns into `REVIEW_STALE` for an approve.
- **`checkPath(kind, path)`:** GitLab's paths may hold `%2F` (an encoded project path or file path). The check decodes `%2F`, then applies the dot-segment test to the decoded path, and still refuses `%2E`, `%5C` and any other encoded byte outside a fixed set (review focus 4). GitHub's paths keep refusing `%2F`.
- **One kind per host:** signing in to a host another kind already uses is `INVALID_INPUT` (`hostKindTaken`), so `requireAccount(accounts, host)` finds one account per host whatever its kind.

#### 3.3.4 The provider interface (PR 3)

- `packages/core/src/applets/review/hosting/api.ts` holds `HostingApi`: today's `GitHubApi` methods (choice 8), plus
  - `kind: AccountKind`;
  - `capabilities: { checkRuns; appIdentity; installations; approvalPinnedToHead; externalChecks; requestChanges }` (booleans);
  - `commits(accountId, repo, from, max, signal)` → `{ commits: { sha, parents }[], truncated }`, newest first (the range walk, §3.4);
  - `externalCheck(accountId, repo, number, name, signal)` and `respondExternalCheck(…)` (GitLab; UNSUPPORTED elsewhere).
- `github/api.ts` re-exports `GitHubApi` as `HostingApi`. `ReviewDeps.github` becomes `ReviewDeps.hosting(kind)`, and each service asks for the provider of the account it uses. PR 3 does this once, mechanically, with the GitHub client unchanged behind it: its tests are the safety net.
- **What depends on capabilities:**
  - the sign-off record: a check run when `checkRuns` and an App sign-in; else a commit status; on GitLab also a response to an external status check of the check's name, when the project has one (Q12);
  - Approve on a moved head is blocked when `approvalPinnedToHead` (GitLab): `VerdictBlock` `headMoved`;
  - Request changes without `requestChanges` (GitLab, unless Q20 finds a REST call): a note, a `failed` status, the external check `failed`, and **unapprove** when the tester's approval stands. The preview lists "Your approval of !12 is withdrawn" (Q13);
  - preflight's `appNotInstalled`, `statusNotAccepted` and the recommended ruleset need `installations` and `checkRuns` (GitHub only);
  - the gate's App rule needs `appIdentity`; without it the record is any status of the check's name, and the summary says "a status any developer can set", as token mode does.
- GitHub's client refuses a nested owner (`INVALID_INPUT`): a GitHub repository is never in a subgroup.

#### 3.3.5 Signing off on GitLab, and the gate

| Verdict | Calls, in order, each recorded as it succeeds (**Retry the rest** as in Phase 1) |
|---|---|
| Approve | `POST …/merge_requests/:iid/approve { sha: <tested> }` (409: `REVIEW_STALE`); the summary note (found by marker and login, `PUT`, else `POST`); the commit status `QA` `success` on the tested commit; the external status check's `passed`, when the project has one named `QA` |
| Request changes | the note; the status `failed`; the external check's `failed`; `unapprove` when the tester's approval stands |
| Comment only | the note |

- **The note** carries GitHub's review body and the summary table together (GitLab has no review body): one per tester per merge request, marked `<!-- suite:review-summary -->`, ending with the Phase 2 marker `<!-- suite:review-check v1 base=<JSON string> head=<sha> -->`.
- **The status:** `name` = the check, `state` `success` or `failed`, `description` ending `· base main` when it fits GitLab's limit, `target_url` = the note.
- **Withdraw** (a base change): a `failed` status, the external check's `failed`, and `unapprove`, after its preview.
- **The gate on GitLab.** `reviews` is derived:
  - an approver is a user in `GET …/approvals`'s `approved_by` who isn't the author, isn't a bot, has access level 30 (Developer) or more (`GET /projects/:id/members/all/:user_id`), and whose newest marked note names H (`head=<H>`) — GitLab's approvals carry no commit, and {brand}'s approve and note are made together on H;
  - the record is the external check's response on H, else the newest status of the check's name on H (any developer can set one; the summary says so);
  - preflight warns `approvalsKept` when the project keeps approvals after new commits (`reset_approvals_on_push: false`).
- **Merged by** squash: `squash_commit_sha`; merge commit: `merge_commit_sha`; fast-forward: neither, so the head is on the target branch (Phase 2's `producer` handles "the head is D").
- `ReviewTarget`, sessions, evidence, captures, notes and the watcher need nothing GitLab-specific. Run locally passes `remoteRef: 'refs/merge-requests/<iid>/head'` (§6.6).

#### 3.3.6 GitLab endpoints (the fake GitLab implements exactly these)

`:id` is the numeric project id, read once per repository (`GET /projects/<encoded path>`) and cached with the repository.

| Use | Endpoint |
|---|---|
| Who am I; a token's expiry | `GET /user`; `GET /personal_access_tokens/self` |
| The project: id, default branch, my access level | `GET /projects/<encoded namespace/name>` |
| Projects I can test (picker without a Project) | `GET /projects?membership=true&min_access_level=20&simple=true&per_page=100` |
| Open merge requests, 100 most recently updated | `GET /projects/:id/merge_requests?state=opened&order_by=updated_at&sort=desc&per_page=100` |
| Review requested from me: one project; every project (Home) | `…/merge_requests?state=opened&reviewer_username=<me>`; `GET /merge_requests?scope=all&state=opened&reviewer_username=<me>&per_page=20` |
| One merge request (head, base, merged state, squash and merge commits) | `GET /projects/:id/merge_requests/:iid` |
| The checklist file at the base | `GET /projects/:id/repository/files/<encoded path>?ref=<base>` |
| Approve, unapprove; approvals; approval settings | `POST …/merge_requests/:iid/approve`, `…/unapprove`; `GET …/merge_requests/:iid/approvals`; `GET /projects/:id/approvals` |
| Notes | `GET`, `POST /projects/:id/merge_requests/:iid/notes`; `PUT …/notes/:note_id` |
| Commit statuses | `POST /projects/:id/statuses/:sha`; `GET /projects/:id/repository/commits/:sha/statuses` |
| External status checks | `GET /projects/:id/external_status_checks`; `POST …/merge_requests/:iid/status_check_responses` |
| A member's access level | `GET /projects/:id/members/all/:user_id` |
| Changed files; ancestry | `GET /projects/:id/repository/compare?from=&to=`; `GET /projects/:id/repository/merge_base?refs[]=&refs[]=` |
| A branch's head; its protection | `GET /projects/:id/repository/branches/:branch`; `GET /projects/:id/protected_branches/:branch` |
| Merge requests of a commit; the commit walk | `GET /projects/:id/repository/commits/:sha/merge_requests`; `GET /projects/:id/repository/commits?ref_name=<sha>&per_page=100` |

The compare answer holds diffs, so the 10 MB cap applies, as on GitHub: too large is `unknown`, and every step is re-tested.

#### 3.3.7 The fake GitLab

`test/fake-gitlab/` (`@suite/fake-gitlab`), a loopback server with exactly §3.3.6's endpoints and the device grant:
- the grant approves after the first poll, or on demand; refresh tokens rotate, and a used one is refused;
- seeded projects: one in a subgroup, a merge request from a fork, a draft, one by the signed-in user, one with an external status check, one that keeps approvals on push;
- `RateLimit-*` headers; switches for 401-then-refresh, 403, 404, 409 on approve, 422, 429 and 5xx;
- it records every request for assertions;
- it reuses `@suite/fake-github`'s request recorder and JSON helpers (exported from there), not copies.

### 3.4 The gate across a range (REVIEW-23)

**The request:** `ReleaseGateRequest` gains `since?: { sha } | null` (additive):
- absent: Phase 2's answer for one commit;
- `{ sha }`: the commit live on the environment;
- `null`: deploy can't say what is live (a first deploy, a history it can't read, Servers that disagree).

**Deploy fills it** (PR 6, deploy's lane, Q18): `gateRequest` takes the newest `succeeded` history entry with a SHA for the environment, when every Server of the environment agrees; else `null`. Rollbacks keep today's rule.

**The provider** (`approvals.ts`, PR 5), for a deployed commit D:
1. `since` absent, equal to D, or D older than it (a redeploy, a step back): Phase 2's answer.
2. `since` null: Phase 2's answer for D's pull request, but with mode `required` the state is `unknown`, reason `rangeUnknown` ("QA: can't tell what is live on production, so the pull requests since the last deploy weren't checked"), so deploy asks a reason. Advisory: D's state, and the summary says the range wasn't checked (Q17).
3. **The walk:** `commits(D)` in pages of 100, at most 500 commits, following first parents from D until `since`. Not reaching it is `unknown`, `rangeTooLarge` (whether the range is long or `since` isn't an ancestor: fail-safe either way).
4. **Each first-parent commit** c in (since, D]: `commitPulls(c)` gives the pull request merged into the environment's branch whose merge or squash commit is c, or that contains c (a rebase merge maps several commits to one pull request). A commit with none is an unreviewed commit (a direct push).
5. More than `RANGE_PULLS_MAX` (30) pull requests: `unknown`, `rangeTooLarge`.
6. **Each pull request** goes through `pullVerdict` (choice 9): its record on its final head, its recorded base against the environment's branch, a writer's approval on that head, with D = its merge commit.
7. **The answer** is `approved` only when every pull request is `approved` and no commit is unreviewed. Otherwise the most severe: `unknown`, then `changesRequested`, then `stale`, then `pending` (unreviewed commits are `pending`, reason `unreviewedCommits`).
   - Summary (one line, ≤ 500): "QA: 4 pull requests since 3f2a1c0: 3 approved, #131 pending (no approving review)".
   - `data.range = { since, pulls: [{ number, state }] (≤ 30), unreviewed, truncated }`, well under 4 KiB.

**Cost and time:** one walk (≤ 5 pages), one ETag-cached `commitPulls` per first-parent commit, about three reads per pull request, at most 8 in flight. A merged pull request's verdict is cached 10 minutes per (repository, number, head), so deploy's second call, at approve, is cheap. The registry's 10 s limit still applies: a slow range is `unknown`, never `approved`.

**Elsewhere:**
- `review.approvals.forCommit` gains `since?`, and `ApprovalStatus` gains `range` (§6.3);
- the approval view lists the pull requests with their states and links;
- `review.approvalFor` gains `since?`, and the gate's `link` carries it.

**Fail-safe in every branch:** an error, a cap, a timeout, a page that doesn't parse, or an unknown live commit under a `required` gate gives `unknown`. Only a complete walk with every pull request approved gives `approved`.

### 3.5 Handing work to designers and QA without staging (Q15)

**The flow (option 1 of the Phase 2 plan §5):** the team's CI builds an OCI image for each pull request head and pushes it to the repository's registry. It records the image on the commit as a commit status with the fixed context `preview-image`, state `success`, the description `<registry>/<path>@sha256:<64 hex>`, and the package page as its target URL. GitLab CI does the same through its statuses API.

**`review`'s side** (PR 14, after Q15 and `sites`' items):
- `review.images.forSession { sessionId }` → `{ image: { reference, digest, builtBy, at } | null }`, from the tested commit's statuses (a provider call that exists).
- **Checks:** the description must parse as `<host>/<path>@sha256:<hex>`; the host must be the code host's registry (`ghcr.io` for github.com, `registry.gitlab.com` for gitlab.com, else the account's own host or `registry.<host>`); the creator must be a writer or the CI's bot (`github-actions[bot]`), and the panel names who built it.
- `ReviewTarget` gains `{ kind: 'image'; reference; digest; siteId | null }` (additive). **Run image** runs `sites.runImage` (a hand-off `sites` defines) with `{ projectId, reference, digest, pullRequest }`. `sites` shows its plan; nothing runs on arrival.
- **Update** at a new head offers that head's image, or says "No image for 9b8e7d1 yet: CI hasn't built it".
- **Posted text** names the target: "Tested image ghcr.io/acme/shop@sha256:ab12cd34… (built by github-actions from 3f2a1c0)". The gate is unchanged: it reads by commit.
- **A link for designers:** `review.testPullRequest` gains an optional `target: 'image'`, so the panel offers **Run image** first. It still starts nothing.
- **Copy workflow:** the workflow template (GitHub Actions or GitLab CI) as text with **Copy**, as the recommended ruleset is. {brand} never commits it.

**What `sites` must add** (items for a later `sites` PR; the names are `sites`' to choose):
1. **An image site:** a `sites.runImage` hand-off (`link: true`; it opens a dialog) and a plan: pull by digest only, never by tag; run with the user's container runtime (Docker or Podman, as Compose services are); publish the image's port on loopback only; a throwaway database (the image's own, or a generated service); the router name `pr-<n>-image.<project>.localhost`.
2. **The container contract** the template documents: one HTTP port (default 8080), a non-production `APP_ENV`, migrations and seeding at start; no host mounts, no developer `.env`, no host network.
3. **Untrusted by default,** like a fork's run: no secret passed in, every run approved after its plan (`execute`), the digest part of the plan's hash.
4. **The pull is the runtime's:** `sites` notes the registry host in the ledger, as for Compose pulls. A private image uses the runtime's own `docker login`; {brand} never holds a registry credential.
5. **The record:** `Site.image { reference, digest, pulledAt }`; moving to a new digest; removing the container and its volume.
6. **The project file:** `sites.image { port?, env? (non-secret), healthPath? }`.

### 3.6 Personas and base vs branch side by side (14.16, REVIEW-25)

**Personas need the application's help.** No file {brand} reads may hold a password (the project file forbids `password` at any depth), and seeded passwords would be secrets in practice. So the team commits a command that prints a one-time login URL for a seeded user (for Laravel, a dev-only command returning `URL::temporarySignedRoute('dev.login', 60, …)`; the docs ship an example).

**What `sites` must add** (for a later `sites` PR):
1. In its project-file section: `personas: { list: [{ id, label, detail? }] (≤ 20; ids `^[a-z0-9][a-z0-9-]{0,31}$`), login: argv with a `{persona}` placeholder }`.
2. A core-internal `personaLogin(siteId, personaId, signal) → URL`, registered for `review` in a shared registry (as release gates are), never an RPC method: the URL is a credential.
3. It runs the argv in the site's worktree with its `.env`, through the recipe's approval ("Run a program?", the recipe's hash), with a 30 s timeout and at most 4 KiB of output; the first line must be an `http(s)` URL on the site's own origin, else it is refused.
4. The URL is never logged, stored, put in an error or returned to a renderer.

**`review`'s side:**
- **Open as…** in the strip lists the personas. Each opens its own review window with its own partition, so two personas never share cookies. The core takes the URL from the registry and passes it to main (`main.reviewWindow.open { url }`); events show it with query values elided.
- Posted text: "Tested as Admin (persona)".

**Side by side:**
- **Compare with base** runs the base as a branch site through the existing hand-off, `sites.runBranch { branch: 'pr-<n>-base', remoteRef: 'refs/heads/<base>' }` (trusted: not a fork; seeded the same way). `sites` needs nothing new: `BranchNameSchema` accepts the name.
- The review window holds two site views side by side, each with its own partition. **Sync** navigates the other view to the same path on its origin. **Capture** takes both, labelled *base* and *branch*.

**Does 14.16 wait?** Yes. Side by side waits for the review window (PRs 7, 8 and 10); personas wait for the review window and `sites`' four items. Both are PR 15.

### 3.7 What crosses the trust boundary

| Item | Renderer ↔ core | Core ↔ main | Core ↔ network | Main ↔ the site |
|---|---|---|---|---|
| Review window | session and browser ids, typed URLs (checked), allow and capture requests; back: URLs with query values elided, blocked hosts, capture records (redacted) | open, navigate, capture, overlay, close; the proxy's credentials (never logged); back: events, the PNG and raw capture data (re-validated) | the proxy's connections, each judged by the gate and recorded | the site's own content only; no preload; CDP from main; the overlay page is {brand}'s own |
| Exploratory, roles | notes and the charter (bounded), the wrap-up preview and its hash | — | the wrap-up comment, on the user's press | — |
| Design overlay | the image as base64 (sniffed and walked in the core) | the checked image, opacity, offset | — | none: the overlay is a separate window |
| AI seam | — | — | 5.16's provider only, with the PR's title, body and file names | — |
| GitLab | accounts and merge requests as for GitHub; never a token | encrypt and decrypt only | `<host>:443`, the token in `Authorization` | — |
| Range | `since` (a SHA) and the range's states | — | GETs only | — |
| Image (later) | the image reference and digest (checked) | — | statuses, a GET | `sites` runs the container |
| Personas (later) | persona ids and labels | the login URL, core → main only | — | the login URL loads in the persona's own partition |

### 3.8 14.14: what `review` needs from the capture and snapshot specs

14.14 isn't built here: it waits for both specs. So that one spec serves `review` and `sites` (13.19, 13.20; `sites`' Phase 3 plan §3.7 lists `sites`' needs), `review` needs:

**From the runtime capture spec:**
1. **Per request, for a branch site:** SQL with bindings, log lines, exceptions, mail sent and queued jobs, each tied to a request id. The review window's requests to the site must be findable: by time window and site, or by a header the window's proxy adds to requests for the target origin (the spec decides; the proxy can add one).
2. **A query** by `{ siteId, since, until, requestIds? }`, bounded (entries, bytes), so a finding bundles only the step's requests.
3. **Redaction in the service,** before anything reaches the core's callers: bindings and log context with secret-looking keys, `Authorization`, cookies, `.env` values. `review` posts none of it anyway, but stores and exports it.
4. **Stable ids** for `sites.openRequest { requestId }` (workflow 6), so `review.openFinding` opens each piece in its applet.
5. **Retention** at least as long as `review.evidence.retentionDays` for requests a finding references, or a copy taken into the finding.
6. **Costs:** the performance budget per request, and whether capture is on by default for branch sites.

**From the database snapshot spec:**
1. **A snapshot at step start, and a diff since,** on the branch database only (a local environment; never a shared, remote or Server database), through the SQL safety gate.
2. **The diff's shape:** per table, inserted, updated and deleted rows, capped (tables, rows, bytes), with primary keys, and the changed columns for updates.
3. **Masking** of personal or secret-looking columns in what the diff returns, and its rules.
4. **Cost per engine** (Postgres templates, SQLite copies, MySQL), the disk cap, and snapshots dropped when the session's evidence goes.
5. **Ids** that `database` opens (`database.openSnapshotDiff`, or the spec's name).

**Also needed for 14.14:** the App's `Issues: read and write` permission for findings posted as issues (the maintainer re-asks installers), and a suite MCP server for the export.

### 3.9 Test ids

- **Review window (PR 10):** `review.target.openWindow`, `review.window.strip`, `review.window.address`, `review.window.go`, `review.window.back`, `review.window.forward`, `review.window.reload`, `review.window.capture`, `review.window.blocked`, `review.window.blocked.<host>:<port>.allow`, `review.window.blocked.<host>:<port>.remember`, `review.window.close`, `review.step.<stepId>.capture`, `review.capture.viewer`, `review.capture.tab.<console|network>`, `review.capture.copy`, `review.capture.remove`; Settings: `review.settings.hosts.<host>:<port>.remove`.
- **Roles and exploratory (PR 11):** `review.checklist.explore`, `review.explore.charter`, `review.explore.minutes`, `review.explore.timer`, `review.explore.note.add`, `review.explore.note.<noteId>`, `review.explore.note.<noteId>.remove`, `review.explore.wrapUp`, `review.explore.preview`, `review.explore.post`, `review.session.mode.<qa|design|product>`, `review.overlay.pick`, `review.overlay.opacity`, `review.overlay.difference`, `review.overlay.toggle`, `review.overlay.remove`, `review.finish.warning.partialChecklist`.
- **GitLab (PR 12):** `accounts.signIn.kind.<github|gitlab>`, and Phase 1's sign-in ids for the rest.
- **Range (PR 12):** `review.approval.range`, `review.approval.range.<n>`.

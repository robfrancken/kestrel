# Runtime capture and database snapshots — design

- **Status:** draft for the coordinator, 2026-10-27. Spec only: nothing is planned or built until it is approved.
- **Serves:** `sites` 13.20 (the request inspector, workflow 6), `review` 14.14 (findings with server-side evidence, workflow 7), `sites` 13.19 (clone from main and seed snapshots), and workflow 11 (`database.cloneTables`, masked staging data). Workflow 1 (`code.explainInDatabase`) reuses its query shape.
- **Builds on:** the suite principles and shell design (§3 egress, §4 safety, §5.3 the workflow catalogue); spec 02 (`02-contracts.md`, the safety gate §2.8, transfer §5.19); WP 2.5 (`wp/2.5-transfer.md`: backup and restore, the job manager, tool detection); the `sites` design (§7 the router, §9 run branch, §13) and its Phase 3 plan (`.superpowers/plans/2026-10-24-sites-phase-3.md`, §3.3 native services, §3.4 sharing, §3.7); the `review` design (§2.3, 14.14) and its Phase 3 plan (`.superpowers/plans/2026-10-27-review-phase-3.md`, §3.1.6 and §3.8); the code query-lens design (`2026-10-14-code-query-lens-design.md`, §3 and §4).
- **Names:** this spec writes `{brand}` and `{applet.<id>}`. `<exe>` stands for `brand.executableName` in a path. The two new contract namespaces are shared, like `accounts`: `capture.*` and `snapshots.*`.

## 1. Intent

### 1.1 Who uses it, and for what

| Consumer | What it needs | Part |
|---|---|---|
| `sites` 13.20, the request inspector (workflow 6) | Every request a local site served, with its SQL, logs, exceptions, mail and queued jobs; each piece opens in its applet (`sites.openRequest { requestId }`) | A |
| `review` 14.14, findings (workflow 7) | The requests of one checklist step, joined to the review window's own network records; a database diff since the step began; both kept with the finding | A and B |
| `code`, workflow 1 | Explain a captured query exactly as a query from a code run | A |
| `sites` 13.19, clone from main and seed snapshots | A branch database cloned from the main site's; a named snapshot of a database to go back to (after seeding, before a migration) | B |
| `database`, workflow 11 | Tables cloned from a staging environment into a local one, with personal data masked | B |

### 1.2 Goals

- **One capture service and one snapshot service** in the core, shared, so no applet builds its own.
- **No change to the user's application:** no package to install, no file written into the project. Capture uses what {brand} already controls: the router and the processes `sites` starts.
- **Local by default, short-lived, redacted:** captures live under `<dataDir>`, expire after a day, and never hold a cookie, a token or a password.
- **Snapshots reuse WP 2.5's backup and restore,** its tool detection, its job manager and its safety gate origin `restore`, rather than a second engine.
- **Every SQL path through the safety gate.** Every clone and restore is previewed and approved.

### 1.3 Non-goals

- Capture of sites {brand} doesn't run (Herd, Valet, Docker Compose apps serving their own ports): their requests don't pass the router, and their processes aren't {brand}'s. The inspector says so.
- Production or staging traffic. Capture is for sites on this machine.
- Replaying captured requests (a replay of a POST is a write; later, if ever).
- Profiling (CPU, memory, flame graphs). Xdebug and Blackfire do that.
- Point-in-time recovery, continuous backups, or snapshots of remote databases.

### 1.4 Anti-goals (never)

- Writing into the user's project, their `.env`, `composer.json` or `bootstrap/cache` to make capture work.
- Recording a request from someone else (a share's visitor) unless the user turned that on for that share.
- Storing a cookie, an `Authorization` header, a share key, a `.env` secret or a password hash.
- A clone from a non-local environment that leaves unmasked rows anywhere, temporary files included.
- Restoring or cloning into an environment tagged `staging` or `production`.

## 2. Decisions at a glance

| # | Decision | Default (questions in §20) |
|---|---|---|
| CS1 | Where the HTTP side is captured | The router's worker, for every request that reaches a site through its `*.localhost` or `.test` name (§4.2) |
| CS2 | Where the app side is captured, for Laravel | A PHP file {brand} prepends to the requests of the processes `sites` starts, which loads {brand}'s own service provider through a package manifest kept under `<dataDir>` (§4.3). Nothing in the project changes |
| CS3 | What joins the two | A `requestId` the router assigns and sends both ways as `X-Request-Id`; the hook reads it, and the review window reads it from the response (§3.3) |
| CS4 | Turning it on | The HTTP side is on for every site {brand} routes; the app side after one press per site, which restarts its processes; share visitors only when the share was started with *Record visitors* (§4.5) |
| CS5 | Retention | 24 hours and 256 MB per site, whichever comes first; what a finding needs is copied into it (§5.3) |
| CS6 | Two kinds of snapshot | *Restorable* snapshots (WP 2.5's backup formats, or a Postgres template) for 13.19 and clones; *row* snapshots (each table's rows in key order) for diffs (§9) |
| CS7 | The safety gate | Reads through `checkAppReads`; every clone, restore and masking statement through origin `restore`, previewed and approved; targets only `local`-tagged environments (§12) |
| CS8 | Masking | The source is streamed from dump tool to restore tool, never written to a file, into a staging database on the local server, masked and checked there before it gets its final name; a `finally` drops it on failure, and a sweep at start drops any left by a crash (§13) |

## Part A — Runtime capture

## 3. What a capture is

### 3.1 The request record (HTTP side)

One record per request the router forwards, from its worker:

| Field | Kept | Notes |
|---|---|---|
| `requestId` | always | §3.3 |
| `siteId`, `host`, `secure` | always | the route's site; `secure` for the router's HTTPS listener |
| `via` | always | `router`, or `share` (a share's listener, §5.4) |
| `method`, `path`, `query` | always | the path ≤ 2,048 characters; the query as key/value pairs, secret-looking keys redacted (§5.1) |
| `startedAt`, `ms`, `upstreamMs` | always | the time to the first response byte, and in all |
| request headers | redacted (§5.1) | at most 100 headers, each value ≤ 4 KiB |
| request body | up to 64 KiB, by type (§5.2) | form and JSON bodies redacted; multipart files kept as name, file name, type and size only |
| `status`, response headers | redacted | `Set-Cookie` values never |
| response body | up to 64 KiB, by type | text, HTML, JSON and XML only; never when `Content-Encoding` isn't `identity` ("compressed, not kept") |
| `asset` | always | true for `image/*`, `font/*`, `text/css`, JavaScript and `video/*` answers; the inspector hides them by default |
| `upgrade` | always | a WebSocket upgrade is one record, with no frames |
| `bodyTruncated`, `dropped` | always | what was cut, and why (§6) |

### 3.2 The app record (Laravel)

One record per request the app handled, written by the hook (§4.3) when the request ends:

| Part | Each item | Cap per request |
|---|---|---|
| `queries` | the code query event's facts exactly (§7): `sql`, `bindings`, `timeMs`, `connection`, `origin`, `driver`, `database`, `rows`, `altered` | 1,000 (the loader's cap), `sql` ≤ 64 KiB |
| `logs` | `level`, `message` (≤ 4 KiB), `context` (redacted JSON, ≤ 4 KiB), `channel`, `at` | 500 |
| `exceptions` | `class`, `message` (≤ 4 KiB), `file`, `line`, `trace` (≤ 50 frames, app frames first, as the loader reports them) | 20 |
| `mail` | `mailer`, `subject` (≤ 998), `from`, `to`, `cc`, `bcc` (addresses, ≤ 50), the text and HTML bodies (≤ 64 KiB each), attachments as name, type and size | 50 |
| `jobs` | `job` (the class), `queue`, `connection`, `delay`, `payloadBytes` (never the payload), `at` | 100 |
| `route`, `status`, `ms`, `memoryPeakBytes` | the matched route's name and URI pattern, the status Laravel sent | — |

A request the app handled without the router (a direct port, a test client) still gets an app record, with an id the hook makes itself (§3.3) and no HTTP side.

### 3.3 `requestId`

- **The format:** `r_` and a UUIDv7 without dashes (34 characters), so ids sort by time and say nothing else.
- **The router assigns it** for each request it forwards, and sends it **both ways**:
  - to the app as `X-Request-Id`, replacing any value the client sent (a client could otherwise make two requests share an id);
  - back to the client as the response header `X-Request-Id`, replacing any value the app set.
- **The hook** reads the request's `X-Request-Id`, and accepts it only when it matches the format. Without one, it makes its own (`a_` and a UUIDv7), and the record has no HTTP side.
- **The core joins** the router's record and the app's by id. Records that never meet stay apart: an app record alone, or a router record alone ("the app recorded nothing": a static file, a crash before the hook ran, or the app side off).
- **The review window** needs no header from its proxy (`review` Phase 3 plan §3.8 item 1): its capture through the DevTools Protocol already sees each response's headers, so it keeps `X-Request-Id` besides `content-type`. That works for `https:` targets too, where the proxy only sees a `CONNECT` tunnel and could add nothing. A step's requests are then exactly the ids its capture holds (an edit to the review Phase 3 plan, §16.5 item 1).
- **`sites.openRequest { requestId }`** (workflow 6) opens the inspector at that record. The id is opaque and local: a link from another machine finds nothing (`NOT_FOUND`).

## 4. Where capture happens

### 4.1 The options

**HTTP side:**

| Option | For | Against |
|---|---|---|
| **The router's worker** (recommended) | It already sees every request to a routed site, HTTPS included since `sites` Phase 3 terminates TLS there; one place for every framework; no change to the app | Requests to a site's direct port aren't seen; the worker's budget must hold (§6) |
| A proxy in the app (a middleware) | Sees what Laravel saw | Laravel only; it changes the app's pipeline |
| The browser (the review window's DevTools Protocol) | Sees what the page saw | Only the review window; the system browser is out of reach |

**App side (Laravel):**

| Option | For | Against |
|---|---|---|
| **A1: {brand}'s prepend file and provider** (recommended): `auto_prepend_file` on the processes `sites` starts; the prepend points Laravel's package manifest at a copy under `<dataDir>` with {brand}'s provider added; the provider listens to Laravel's own events | No change to the project; the full picture (SQL with bindings and origins, logs, exceptions, mail, jobs); exact joins by `requestId`; reuses the code loader's PHP | Only for processes {brand} starts; depends on two Laravel facts to verify (Q2); {brand}'s code runs inside the app's requests |
| A2: a Composer dev package the user installs (`composer require --dev …`) | The usual way (Telescope, Debugbar) | Changes `composer.json` and the lock file, so the team's project; refused by the brief unless a button says so, and then still a commit someone must make |
| A3: read what the app already writes: `storage/logs`, Telescope's tables when installed, Mailpit's API, the database server's statement log (native services) | No code inside the app | Partial (no bindings on SQLite, no origins), joins by time only, Telescope is rarely on in branches; the statement log is {brand}'s only for native services |
| A4: a PHP extension (the observer API) | Framework-free, low overhead | A native build per PHP version, OS and architecture; signing; only {brand}'s managed PHP. Rejected |

**Recommendation:** the router for the HTTP side, and A1 for Laravel's app side. A3 is the fallback where A1 can't run: `sites` already tails the Laravel log (its Phase 2 health ladder), so log lines of a site without the hook still reach the inspector, joined by time and marked *approximate*.

### 4.2 The HTTP side, in the router's worker

- **Where:** `packages/egress/src/router/capture.ts`, called by the proxy core (`listenProxy`) for the router's listeners and, when its share says so, a share's listener (§5.4).
- **What it does per request:**
  1. assigns `requestId` and sets `X-Request-Id` on the forwarded request (after the header filter, so a client's value is gone);
  2. tees the request body as it streams to the site: chunks are referenced, not copied, until 64 KiB, and the rest only counted;
  3. does the same for the response, and sets the response's `X-Request-Id`;
  4. posts the record to the core in a batch (every 250 ms, or 100 records), in memory only. The core redacts it (§5.1) before it is stored.
- **Never:** it never delays forwarding for capture, never buffers a whole body, and never writes to disk (the core does).
- **Messages** (worker ↔ core, like the router's `routes`): core → worker `{ type: 'capture', sites: { siteId, hosts, mode: 'off' | 'http' | 'full' }[] }`; worker → core `{ type: 'captured', records, dropped }`.
- **Off** for a site means the request is forwarded exactly as today: no id, no header, no tee.

### 4.3 The app side for Laravel (A1)

**How {brand}'s code gets into the app's requests without touching the project:**
1. `sites` starts the site's PHP processes with `auto_prepend_file=<dataDir>/capture/php/prepend.php`:
   - for its detected `web` process, it runs the server directly (`{php} -d auto_prepend_file=… -S 127.0.0.1:{port} -t public <framework>/src/Illuminate/Foundation/resources/server.php`), which is what `artisan serve` itself runs;
   - for a recipe's own PHP process, it passes the same setting through an extra ini scan directory (`PHP_INI_SCAN_DIR`), which `php -S` children inherit (Q2 checks whether `artisan serve` passes it on);
   - its `queue` process gets the same, so jobs run by the worker can be recorded later (not in v1).
2. The prepend file (`packages/core/src/capture/php/prepend.php`, shipped with the app) runs before `public/index.php`. It:
   - returns at once unless `SUITE_CAPTURE_DIR` is set and the request is a web request, or when the request carries `X-Suite-Via: share` (§5.4);
   - sets `APP_PACKAGES_CACHE` to `<dataDir>/capture/sites/<siteId>/packages.php`, Laravel's own override for where it keeps its package manifest (Q2);
   - when that file is missing or older than `vendor/composer/installed.json`, builds it with the app's own `Illuminate\Foundation\PackageManifest` (so discovery and `dont-discover` work exactly as Laravel does), adds {brand}'s provider entry, and writes it to a temporary file renamed into place;
   - registers an autoloader for {brand}'s namespace only (`SuiteCapture\`), mapped to files under `<dataDir>/capture/php/`.
3. **The provider** (`SuiteCapture\CaptureServiceProvider`) listens to Laravel's events: `QueryExecuted`, `MessageLogged`, `MessageSent`, `JobQueued`, `RequestHandled`; and registers a `reportable` callback on the exception handler that records and returns, so the app's own reporting is unchanged. It reuses the code loader's `Frames` (origins) and `Bindings` (values as the database got them) classes, moved into a PHP file both include (§15, WP 13.20c).
4. **When the request ends** (the app's `terminating` callback, or at shutdown), it writes one line, `\x1e` + JSON + `\n`, to `<SUITE_CAPTURE_DIR>/<pid>.ndjson` with `LOCK_EX`, opening and closing the file for each line. Each worker process has its own file.
5. **The core** (`packages/core/src/capture/spool.ts`) moves each spool file aside every 250 ms, reads it a second later (no line takes longer to write), and deletes it. So a line, not yet redacted, lives on disk for about a second, in a `0700` folder. The core parses each line against the contract's schema, redacts it (§5.1), joins it with the router's record and stores it (§5.3). A spool file over 64 MB, or a line over 4 MiB, is cut and counted as dropped.

**What the hook never does:** change a response, a query, a log call's return or the exception handler's decision; read the request or response body (the router has them); read `.env` beyond the values it redacts (§5.1); open a socket; write anywhere but its spool folder.

**Versions:** Laravel 10, 11 and 12 on PHP 8.1 and later (the loader's floor). Older versions, Octane and other long-running servers (Swoole, RoadRunner, FrankenPHP's worker mode) get the HTTP side only in v1: the prepend file returns without hooking when it sees them.

### 4.4 What each framework gets in its first version

| Site kind | HTTP side | App side |
|---|---|---|
| Laravel 10–12 run by `sites` (`artisan serve` or its own `php -S`) | yes | SQL with bindings and origins, logs, exceptions, mail, jobs queued (A1) |
| Laravel under Octane, or older than 10 | yes | the Laravel log, joined by time (A3) |
| Plain PHP (`php -S`) | yes | fatal errors, from the prepend file's shutdown check only |
| Symfony, WordPress, other PHP frameworks | yes | none in v1; Symfony's own events are the obvious next hook |
| Node (`dev` process) | yes | none |
| A site {brand} doesn't run, or its direct port | no | no |

### 4.5 Turning it on

- **Per site,** `capture` is `off`, `http` or `full`, stored with the site (not in the project file: it's personal).
- **Default `http`** for every site {brand} routes: the request records cost little and stay local.
- **`full` after one press per site:** the inspector's **Record queries, logs and mail** explains "This runs {brand}'s recorder inside shop's PHP processes while {brand} runs them. Nothing in the project changes." Pressing it restarts the site's PHP processes with the hook; the choice is remembered. Branch sites started from `review` take their main site's choice.
- **Off** stops recording and restarts the PHP processes without the hook. **Clear** deletes the site's records.
- **Shares:** §5.4.

## 5. Redaction, storage and retention

### 5.1 Redaction

One redactor, in the core, before anything is stored, exported or shown: `redactSecretShapes(text)` and `redactTexts` in `packages/core/src/util/redact.ts` (the first built by `review` Phase 3 PR 8) and `isSecretKeyName` in contracts. The router's worker and the hook make no copy of these rules: the worker's records reach the core in memory, and the hook's spool lines live about a second (§4.3). This spec adds a function for structured values beside them, `redactRecord`, which walks headers, fields and JSON with `isSecretKeyName` and hands text to `redactSecretShapes`.

| What | Rule |
|---|---|
| Headers | `Cookie`, `Set-Cookie`, `Authorization`, `Proxy-Authorization`, and any header whose name is secret-looking (`X-Api-Key`, `X-Csrf-Token`, …): the value becomes `[redacted]` |
| Query and form fields, JSON keys at any depth | a secret-looking key's value becomes `[redacted]`; `_token` (Laravel's CSRF field) too |
| Multipart | file parts: name, file name, type and size only; text parts as form fields |
| Free text (log messages, exception messages, mail bodies, bodies of other text types) | `redactSecretShapes`: bearer tokens, JWT-shaped strings, `key=value` pairs with a secret-looking key, long base64 or hex runs |
| Bindings | a string binding that looks like a secret (a bcrypt or argon hash, a JWT, a long token) becomes `[redacted]`, and the query is marked `altered`, which turns off Explain for it (§7) |
| The site's own secrets | the values of the site's `.env` keys that are secret-looking (`APP_KEY`, `DB_PASSWORD`, `MAIL_PASSWORD`, …), four characters or longer, replaced wherever they appear (`redactTexts`). The core reads them from the site's `.env` for this and keeps them in memory only |
| The share key | never recorded: the share listener removes the key's query parameter and cookie before the record is made |

Personal data (names, email addresses, order contents) is kept, as screenshots keep it: the inspector is the developer's own view of their own local site. It never leaves the machine unless the user exports or copies it (§8.2).

### 5.2 Caps

| What | Cap |
|---|---|
| Request or response body kept | 64 KiB each (setting `capture.bodyKiB`, 0–1,024) |
| Headers | 100 per message, 4 KiB per value |
| One stored record (both sides) | 2 MiB; past it, bodies go first, then queries past the first 200 |
| Records per site | 10,000 |
| Bytes per site | 256 MB (setting `capture.siteMiB`, 16–4,096) |
| All sites | 1 GiB; past it, the oldest records of any site go first |

### 5.3 Storage and retention

- **Where:** one SQLite file per site, `<dataDir>/capture/sites/<siteId>/capture.db` (WAL), next to `spool/` and `packages.php`; folders `0700`, files `0600`. A separate file keeps capture's writes off the app store.
- **Tables:** `requests` (the record's summary columns and its redacted JSON), with indexes on `started_at` and `request_id`. Writes are batched in one transaction every 250 ms.
- **Retention:** 24 hours (setting `capture.retentionHours`, 1–168). A sweep runs every 10 minutes and at core start, deleting expired records, then the oldest past the caps, then orphaned spool files.
- **Removing a site** deletes its folder. **Clear** deletes its records.
- **Findings keep their own copy:** `capture.copyForFinding` (§8.3) returns the joined, redacted records of a step, which `review` stores with the finding under its evidence retention, so capture's 24 hours never take a finding's evidence (review §3.8 item 5).
- **Not encrypted at rest** (Q6): the records are redacted local development data under the user's own folder, like the site logs `sites` keeps.

### 5.4 Shares

- **A share's listener records nothing by default,** whatever the site's mode. Its HTTP side is off, and it sets `X-Suite-Via: share` on every request it forwards (the share listener and the router both drop any value a client sent). The hook skips a request that carries it, so the app side records nothing either.
- **Record visitors** is a checkbox in the share dialog, off by default and unchecked again at every new share. Ticked, the listener's HTTP side is on and it sends `X-Suite-Via: share-recorded`, which the hook records. Records carry `via: 'share'` and the visitor's address (the LAN peer, or `tunnel`), and the share's indicator says "Recording visitors".
- The share key is never recorded (§5.1).

## 6. The router's performance budget

The router forwards every request of every routed site, so capture must not make it slower in a way a developer notices.

**The budget** (per request, on the maintainer's Mac, against the Phase 2 router without capture):
- added latency to the first byte: p50 ≤ 0.5 ms, p99 ≤ 2 ms;
- added worker CPU ≤ 15% at 200 requests a second with 64 KiB bodies both ways;
- the worker's heap for capture ≤ 64 MB, whatever the load.

**How it is measured:** WP 13.20b adds a benchmark (`packages/egress/test/router-capture.bench.ts`) that runs the router on loopback against a fixture upstream, with capture off and on, at 50, 200 and 1,000 requests a second, with 0, 4 and 64 KiB bodies, and reports p50 and p99 time to first byte and the worker's CPU and heap. It runs on the maintainer's Mac before 13.20b merges, and the numbers go in the PR. This spec sets the budget; it hasn't measured it.

**What is dropped when over budget,** in this order, never the forwarding itself:
1. bodies of asset answers (they are hidden by default anyway);
2. all bodies, keeping the request lines and headers;
3. asset records;
4. whole records.

The worker sheds when its pending batch passes 1,000 records or 32 MB, or when the core hasn't taken a batch for 2 s. It counts what it dropped per site (`dropped`), and the inspector shows "312 requests weren't recorded: the router was busy".

## 7. Queries and workflow 1

- **One query shape.** A captured query carries exactly the code run's `query` event facts (`contracts/src/applets/code/events.ts`: `sql`, `bindings`, `timeMs`, `connection`, `origin`, `driver`, `database`, `rows`, `altered`). The contract PR moves that object's schema to a shared `QueryFactsSchema` that both the code event and the captured query use, so the query-lens functions (`workbench/lens/`: shapes, duplicates, N+1, slow) run on captured requests unchanged, through `shared/` in the renderer.
- **The hook reports values as the loader does:** bindings through `prepareBindings`, the same encoding and caps, `altered` when a value was cut or redacted, origins from the same `Frames` walk.
- **Explain from the inspector** goes through workflow 1's receiving command, `database.openSqlWithPlan { sql, bindings, target, mode: 'plan' }` (the catalogue's name, provisional today). The target is the site environment's linked connection, chosen as the query-lens design §4.2 chooses it. `database` builds the command in WP 13.20f (Q9), taking over the composition `code.explainInDatabase` does today (query-lens §4.7 foresaw this), so the two flows can't drift. Until it exists, the inspector shows **Copy SQL** only.
- `altered` turns Explain off with its reason, as in the lens.
- **Open in {applet.code}:** the query's origin opens in the editor (`shell.openInEditor { path, line }`), the site's root mapped as the lens maps a run's root.

## 8. The renderer's contract (Part A)

### 8.1 Types

```ts
type CaptureMode = 'off' | 'http' | 'full';
interface CapturedRequestSummary {
  requestId: string; siteId: string; via: 'router' | 'share' | 'app';
  method: string; path: string; status: number | null; startedAt: string; ms: number | null;
  asset: boolean; app: boolean;            // the app side recorded it
  counts: { queries: number; slow: number; logs: number; errors: number; mail: number; jobs: number };
}
interface CapturedRequest extends CapturedRequestSummary {
  query: { key: string; value: string }[];
  request: { headers: [string, string][]; body: CapturedBody | null };
  response: { headers: [string, string][]; body: CapturedBody | null } | null;
  route: { name: string | null; uri: string } | null;
  queries: CapturedQuery[];                // QueryFactsSchema
  logs: CapturedLog[]; exceptions: CapturedException[]; mail: CapturedMail[]; jobs: CapturedJob[];
  approximate: boolean;                    // logs joined by time (A3)
  truncated: { body: boolean; queries: boolean; logs: boolean };
}
interface CapturedBody { type: string; bytes: number; text: string | null /* null: binary or compressed */; truncated: boolean }
```

### 8.2 Methods and events

| Method | Params → result |
|---|---|
| `capture.requests.list` | `{ siteId, since?, until?, filter?: { text?, status?: 'error' \| 'ok', hasErrors?, hideAssets? (default true) }, cursor?, limit? (≤ 200) }` → `{ items: CapturedRequestSummary[], next: string \| null, dropped }` |
| `capture.requests.get` | `{ requestId }` → `CapturedRequest` |
| `capture.requests.clear` | `{ siteId }` → void |
| `capture.mode.get` / `.set` | `{ siteId }` → `{ mode, appSupported: boolean, reason: string \| null }`; `{ siteId, mode }` → void (restarts the site's PHP processes when the app side changes) |
| `capture.export` | `{ requestIds (≤ 200), path }` → `{ file }`: one NDJSON file into a `folder` grant, redacted as stored |

- **Event** `capture.requests.added { siteId, count, dropped }`, broadcast, at most 4 a second per site, so the inspector's list follows.
- **Settings:** `capture.retentionHours` (24), `capture.siteMiB` (256), `capture.bodyKiB` (64).
- **Hand-off:** `sites.openRequest { requestId }` stays as it is (catalogue workflow 6, `link: true`); it opens the inspector and reads.
- **Errors:** existing codes. `NOT_FOUND` for an expired or unknown id.

### 8.3 Core-internal API for `review`

```ts
// packages/core/src/capture/api.ts
interface CaptureApi {
  /** The joined, redacted records: by ids (the review window's), or a site and a time window; at most 200. */
  forFinding(q: { siteId: string; requestIds?: string[]; since?: string; until?: string }, signal: AbortSignal):
    Promise<{ requests: CapturedRequest[]; truncated: boolean }>;
}
```
`review` stores the answer with the finding (review §3.8 items 2 and 5).

### 8.4 The inspector (13.20e, in `sites`)

A **Requests** tab on a site: the list (method, path, status, time, query count, error and mail badges; assets hidden by default); the detail with tabs **Request**, **Response**, **Queries** (with the lens's badges and summary), **Logs**, **Exceptions**, **Mail**, **Jobs**. Every body and mail is shown as text, never rendered: HTML appears as source. **Copy as cURL** leaves out every redacted header. Each query offers **Explain in {applet.database}**, each origin and exception frame **Open in editor**. All text comes from the feature's locale file, and every control has a `data-testid`.

## Part B — Snapshots and clones

## 9. Two kinds of snapshot

| Kind | What it is | Restorable | Used by |
|---|---|---|---|
| **Restorable** | A whole database at a moment, in a format its engine restores: a SQLite file, a Postgres custom-format dump or template database, a MySQL or MariaDB SQL dump | yes | 13.19 (seed snapshots, *before migrate*, clone from main); workflow 11 (the source of a clone is streamed, not kept) |
| **Rows** | Each table's rows in primary-key order, as NDJSON, read through the core's own sessions | no | 14.14 (the database diff of a step) |

Both are records of the shared snapshot service (`packages/core/src/snapshots/`), with one store, one cap and one sweep.

## 10. The method per engine

### 10.1 Restorable snapshots and restores

| Engine | Snapshot | Restore (into a new or replaced database) |
|---|---|---|
| SQLite | WP 2.5's online backup (`backupSqlite`) to `<dataDir>/snapshots/<id>.sqlite`, while the site runs | a copy of the file next to the target, then a rename over it when no session uses the target; else "open as a new connection", as WP 2.5's restore offers |
| Postgres, same server, no other session on the source | `CREATE DATABASE "<db>__snap_<id>" TEMPLATE "<db>"`: a file-level copy on the server, seconds for a local database | `CREATE DATABASE "<target>" TEMPLATE "<db>__snap_<id>"` (after `DROP DATABASE` of the target when it is replaced) |
| Postgres, otherwise | WP 2.5's `pg_dump -Fc` (no owner, no privileges) to `<dataDir>/snapshots/<id>.dump` | WP 2.5's `pg_restore` into the new database |
| MySQL, MariaDB | WP 2.5's `mysqldump`/`mariadb-dump --single-transaction --routines --triggers --events` to `<dataDir>/snapshots/<id>.sql` | WP 2.5's `mysql`/`mariadb` client into the new database |

- **The template path** needs no other session on the source database; Postgres refuses it otherwise. {brand} never terminates sessions itself. The plan checks `pg_stat_activity` first and, when the site's own processes hold sessions, offers **Stop shop's processes for the snapshot** (through `sites`, which restarts them after), else falls back to `pg_dump` (Q14).
- **Native services** (`sites` Phase 3 §3.3) make the template path the usual one for Postgres: {brand} knows every client of the instance. MySQL and MariaDB have no cheap same-server copy (the clone plugin copies a whole instance), so they dump and load; on a local instance that takes seconds for development-sized data.
- **Clone from main** (13.19): a branch database made from the main site's database instead of migrate and seed. It is a restorable snapshot of the main database restored into the branch's name, in one plan, through the same paths. The main database is the developer's own local one, so it isn't masked.
- **Seed snapshots** (13.19): after a branch's migrate and seed, `sites` takes a restorable snapshot labelled *seeded*. **Reset to clean state** restores it instead of migrating and seeding again, when the branch's migrations haven't changed since (the plan compares the `migrations` table).

### 10.2 Clones from another environment (workflow 11)

`database.cloneTables { fromEnv, toEnv, tables, masking }` (§16) copies tables from an environment's connection (staging, through its SSH tunnel when it has one) into a local one:
1. **Stream, never store:** WP 2.5's dump tool, limited to the chosen tables and data with their structure, writes to its standard output, which is piped straight into the local restore tool's standard input. No dump file of unmasked data is ever written (CS8). The pipe is a new helper beside `runTool` in `transfer/tools/run.ts`: both processes start together, a failure of either kills both, and cancel kills both.
2. **Into a staging database** on the local server, named `<target>__masking_<id>`, never the target's name (§13).
3. **Mask** (§13), then give it its final name.

A source tagged `production` is refused in v1 (Q12). A target that isn't tagged `local` is refused (§12).

### 10.3 Rows snapshots

- For each table with a primary key (at most 200 tables), the core streams `SELECT * FROM t ORDER BY <pk>` through WP 2.5's streaming select (the export engine's `Dialect.select` path, never the result store) into `<dataDir>/snapshots/<id>/<n>.ndjson`, one value encoding with the export's `CellValue` rules.
- A table without a primary key gets its row count only, and the diff reports "rows added or removed: n" for it.
- **Caps:** 256 MB per rows snapshot; past it, the snapshot stops and the diff says which tables it didn't read.
- **Cost:** a full read of the database, as a job with progress and cancel. §14 decides when it runs.

## 11. Where snapshots live

- **Files** under `<dataDir>/snapshots/` (folder `0700`, files `0600`), named by the snapshot's uuid; written to a `.part` file and renamed.
- **Template snapshots** live on the database server, as databases named `<db>__snap_<id>` (cut to 63 characters with a hash, as `sites`' branch names are). Their size is read from the server (`pg_database_size`).
- **Records** in the app store: `snapshots(id, kind 'restorable' | 'rows', engine, connection_id, database, method 'file' | 'dump' | 'template', file, server_name, label, origin 'user' | 'seeded' | 'beforeMigrate' | 'step', site_id, bytes, created_at)`.
- **The cap:** 10 GiB in all (setting `snapshots.maxGiB`, 1–200). A new snapshot that would pass it is refused (`storageFull`), naming the largest ones.
- **Retention:**
  - snapshots the user made stay until removed;
  - automatic ones (`seeded`, `beforeMigrate`) keep the newest 3 per database (setting `snapshots.autoKeep`);
  - rows snapshots go as soon as their diff is made, and at most 24 hours after they were taken;
  - a branch site's snapshots go with the site (its remove plan lists them).
- **The sweep** at core start and every hour: files with no record, `.part` files, records whose file is gone, template databases and staging databases left by a crash (§13), each through the safety gate.
- **Not encrypted** (Q6): local development data under the user's folder, `0700`. A clone from staging is masked before any byte of it is written to a file or a database {brand} names as the target.

## 12. The safety gate

Every statement goes through the core's safety gate, and every write is previewed and approved.

- **Reads** (rows snapshots, sizes, `pg_stat_activity`, the schema for masking) run on the connection manager's sessions and pass `checkAppReads`, as {brand}'s other own reads do.
- **Writes** (`CREATE DATABASE … TEMPLATE`, `DROP DATABASE` of a replaced target or a removed template snapshot, the masking `UPDATE`s, a restore tool run) use origin **`restore`**, so they show in the console log with restores, under the target connection's safe-mode level. No new origin (Q8).
- **One plan per action.** `snapshots.plan` returns every statement and tool run as text (the tool runs as their argv, without a password), the target database, its environment, what is replaced, the masking table (§13) and the gate's `ConfirmationRequired`. `snapshots.apply { planId, confirmationToken? }` rebuilds the plan and refuses `PREVIEW_REQUIRED` when its hash changed, as `sites`' branch plans do. Then `requireApproval`:
  - a snapshot (it reads, and writes only {brand}'s own files or `__snap_` databases): risk class `write` in the source's environment (default `allow` on `local`);
  - a clone into a new database: `write` in the target's environment, at least `confirm` (`ApprovalRequest.atLeast`) when the source isn't local, naming the source environment;
  - a restore or clone that replaces an existing database: `destructive`, at least `typed` with the database's name, on every environment, because the target is replaced whole.
- **Targets are local only.** A restore, a clone or a masked copy may write only to a connection whose environment is tagged `local`, or a connection with no Project link whose own tag is `local` or `development`. Anything else is `INVALID_INPUT` (`targetNotLocal`), before a plan is made (Q10).
- **Names** go through `quoteIdentifier`, values through `dialect.literal()`; nothing is built with `${}`. Snapshot and staging names are {brand}'s own pattern, checked again before every `DROP DATABASE`: the sweep drops only names matching `__snap_<id>` or `__masking_<id>` whose id is in its records or whose marker table says so (§13).

## 13. Masking (workflow 11)

### 13.1 Which columns

A column is masked when any of these says so, and the plan lists each with the reason:
1. **The team's rules** in the project file's `database.masking` section (committed, team-shared; `database` owns its schema, Q11):
   ```json
   "database": { "masking": {
     "tables": { "users": { "email": "email", "name": "name", "notes": "null" } },
     "columns": { "phone": "phone", "vat_number": "hash" },
     "keep": ["users.locale"]
   } }
   ```
   `tables` names exact columns; `columns` applies to a column of that name in any table; `keep` turns off a detected column.
2. **Names:** a fixed list, matched case-insensitively as whole words of the column name: `email`, `phone`, `mobile`, `first_name`, `last_name`, `full_name`, `name` (on tables named like `users`, `customers`, `people`, `contacts`, `members`), `address`, `street`, `postcode`, `zip`, `city`, `birth`, `dob`, `ip`, `ip_address`, `iban`, `card`, `ssn`, `tax_id`, `passport`; and the secret ones, always masked: `password`, `remember_token`, `api_token`, `token`, `secret`, and `two_factor_*`.
3. **Types:** Postgres `inet`, `cidr` and `macaddr`.

Text and JSON columns of a table that has masked columns, but aren't masked themselves, are listed under **Check by hand** (`notes`, `meta`, `payload`): free text can hold personal data no rule finds.

### 13.2 The functions

A fixed list, each a per-dialect SQL expression the core builds (never SQL from the project file):

| Function | Result | Keeps |
|---|---|---|
| `email` | `user-<h>@example.test`, `<h>` a hash of the row's key | unique, valid email |
| `name` | `Person <h>` | — |
| `phone` | `+1 555 01<last two digits of h>` | a valid-looking number |
| `text` | `[masked]` | — |
| `hash` | the first 16 hex of SHA-256 of the value with a salt made for this clone | equal inputs give equal outputs, so joins on masked values still match |
| `date` | the value shifted by a number of days from −365 to 365, chosen once per clone | order within a column |
| `ip` | `192.0.2.<h mod 256>` (the documentation range) | — |
| `null` | NULL (nullable columns only; else `text`) | — |
| `keep` | the value | — |

The salt and the shift live in core memory for the clone and are dropped after it. Secret columns (`password`, tokens) always get `text`, or NULL when nullable, whatever the rules say: a clone never carries a usable hash.

### 13.3 How a masked clone is made, and why nothing unmasked is left

1. **Plan** (`snapshots.plan { action: 'clone' }`): the source schema (tables, columns, types, keys), the rules, the masking table, the statements; approval as §12.
2. **Staging database:** `CREATE DATABASE "<target>__masking_<id>"`; on MySQL and MariaDB, its first table is `__suite_masking` (a marker naming the clone). SQLite: a file `<target>.masking-<id>` beside the target.
3. **Stream** the chosen tables into it (§10.2). No file.
4. **Mask** each table in its own transaction (`UPDATE … SET col = <expr>` for every masked column), then **check** each column (a count of rows whose value doesn't match the function's output pattern must be 0), else stop with `maskingIncomplete`.
5. **Name it:** Postgres `ALTER DATABASE … RENAME TO "<target>"`; SQLite a rename of the file; MySQL and MariaDB have no database rename, so the tables are moved with `RENAME TABLE … TO "<target>".…` and the staging database (and its marker) dropped.
6. **On any failure or cancel,** a `finally` drops the staging database or file. **At core start,** the sweep drops every `__masking_` database or file still there (§11), before any connection can open it.

The staging database never gets a connection in {brand}'s list, the inspector or a hand-off. Deleted files aren't shredded: masking keeps unmasked data out of what {brand} keeps, not out of the disk's free blocks.

**What masking doesn't promise** (said in the dialog): data in JSON or free-text columns no rule names, binary columns, and tables left out of the clone. It is a development convenience, not anonymisation for compliance.

## 14. The step diff (`review` 14.14)

**What `review` asks for** (its Phase 3 plan §3.8): a snapshot when a step begins and a diff when the tester files a finding, on the branch database only, bounded.

- **When:** the session's **Track database changes** (per session) takes a rows snapshot (§10.3) when a step is focused for the first time, and another at **File a finding**. It is on by default when the branch database is 64 MB or smaller by the engine's own estimate (`pg_database_size`, `information_schema.tables`, the file's size), and offered with that estimate otherwise (Q13).
- **Where:** only the branch database of a site in a `local`-tagged environment, through the environment's linked connection. Never a Server's database, a shared one or a non-local one.
- **The diff** is a merge of the two snapshots' sorted files, table by table:
  - per table: inserted, updated (each changed column's old and new value) and deleted rows, by primary key;
  - **caps:** 50 tables, 100 rows a table, values cut at 1 KiB, 1 MB of JSON; what was left out is counted;
  - secret columns (§13.1's secret names) show `[redacted]`; other values are kept, as screenshots keep what they show.
- **Beside it,** the finding lists the step's write queries from capture (§3.2), so "what changed" sits next to "the statements that changed it".
- **Kept:** `review` copies the diff into the finding (`snapshots.diffForFinding`, §16.3); both rows snapshots are deleted once the diff is made.
- **Cost:** two full reads of the branch database, each a cancellable job. One step's tracking runs at a time per session; a new step's snapshot waits for the previous diff.

## 15. What is reused

| Need | Reused | Added |
|---|---|---|
| Tool detection, versions, compatibility (`pg_dump` ≥ the server's major) | `transfer/tools/{detect,status}.ts` | — |
| The endpoint, SSH tunnels, TLS options | `ConnectionManager.toolEndpoint` | — |
| Passwords to tools | `PGPASSWORD`; the MySQL option file (`transfer/tools/secrets.ts`) | — |
| Running tools, progress, cancel, temp folders | `runToolInJob`, `toolTempDir`, the job manager | the dump-to-restore pipe helper (§10.2) |
| SQLite backup | `backupSqlite` | — |
| Dump and restore arguments | `pgDumpArgs`, `mysqlDumpArgs`, the restore modules | a split of `startBackup` and `startRestore` into a job-free function and the job wrapper, so snapshots run them inside their own jobs (13.19a) |
| Restore's gate and summary | origin `restore`, `ConfirmationRequired` | the plan of §12 |
| Streaming reads | the export engine's `Dialect.select` | rows snapshots and the diff (§10.3, §14) |
| Query facts, origins, values as the database got them | the code loader's `Frames` and `Bindings` | moved into a PHP file the loader and the capture hook both include (13.20c, a `code` lane amendment) |
| Text redaction | `redactSecretShapes`, `redactTexts`, `isSecretKeyName` | `redactRecord` beside them, for headers, fields and JSON (§5.1) |
| The router's proxy core, header filter, share listener | `packages/egress/src/router/proxy.ts` | the capture tee (§4.2) |

## 16. Contract items and edits to other specs

All additive, in one contract PR first (13.20a), taking the next free minor when it opens (review Phase 3's PR 1 takes 2.33.0). Its 02 §5 note is the next free label after §5.aj. Both namespaces are shared (`NAMESPACE_OWNERS.capture = 'shared'`, `snapshots` likewise).

### 16.1 Capture

§8.1 and §8.2: the types, `capture.requests.list`, `.get`, `.clear`, `capture.mode.get`, `.set`, `capture.export`, the event `capture.requests.added`, three settings. `QueryFactsSchema` moves out of `applets/code/events.ts` into a shared file, which the code `query` event and `CapturedQuery` both use (the code event's shape is unchanged).

### 16.2 Snapshots

```ts
type SnapshotKind = 'restorable' | 'rows';
interface Snapshot { id: string; kind: SnapshotKind; engine: EngineId; connectionId: string; database: string;
  method: 'file' | 'dump' | 'template'; label: string | null; origin: 'user' | 'seeded' | 'beforeMigrate' | 'step';
  siteId: string | null; bytes: number | null; createdAt: string }
type SnapshotAction =
  | { action: 'create'; connectionId: string; database: string; label?: string }
  | { action: 'restore'; snapshotId: string; into: { connectionId: string; database: string } }
  | { action: 'clone'; from: { connectionId: string; database: string; tables?: string[] };
      into: { connectionId: string; database: string }; masking: 'project' | 'none' }
  | { action: 'remove'; snapshotId: string };
interface SnapshotPlan { planId: string; action: SnapshotAction['action']; target: { connectionName: string;
  database: string; environment: EnvironmentTag; replaced: boolean } | null;
  steps: { title: string; sql: string | null; argv: string[] | null }[];
  masking: { table: string; column: string; fn: MaskingFunction; reason: 'rule' | 'name' | 'type' | 'secret' }[];
  checkByHand: { table: string; column: string }[]; estimateBytes: number | null;
  confirmation: ConfirmationRequired | null; warnings: ('otherSessions' | 'largeDatabase' | 'productionSource')[] }
interface RowsDiff { id: string; tables: { name: string; inserted: Row[]; updated: { key: Row; changes: Record<string,
  { from: CellValue; to: CellValue }> }[]; deleted: Row[]; omitted: number; keyless: boolean }[]; omittedTables: number }
```

| Method | Params → result |
|---|---|
| `snapshots.list` | `{ connectionId?, siteId? }` → `Snapshot[]` (≤ 500) |
| `snapshots.plan` | `SnapshotAction` → `SnapshotPlan` |
| `snapshots.apply` | `{ planId, confirmationToken? }` → `{ jobId }`; `PREVIEW_REQUIRED` when the plan changed |
| `snapshots.diff.get` | `{ diffId }` → `RowsDiff` |

- **Event** `snapshots.changed { snapshotId, reason: 'created' | 'removed' | 'restored' }`, broadcast.
- **Settings:** `snapshots.maxGiB` (10), `snapshots.autoKeep` (3).
- **INVALID_INPUT reasons:** `targetNotLocal`, `productionSource`, `storageFull`, `otherSessions`, `maskingIncomplete`.
- **Masking:** `MASKING_FUNCTIONS`; the `database.masking` project-file schema (in `database`'s project section, with the file's forbidden keys).

### 16.3 Core-internal APIs

```ts
// packages/core/src/snapshots/api.ts — for review 14.14 and sites 13.19
interface SnapshotsApi {
  rows(target: { connectionId: string; database: string }, signal: AbortSignal): Promise<{ snapshotId: string }>;
  diff(before: string, after: string, signal: AbortSignal): Promise<RowsDiff>;   // deletes both snapshots
  restorable(target: { connectionId: string; database: string }, origin: Snapshot['origin'], signal: AbortSignal):
    Promise<Snapshot>;
}
```
With `CaptureApi` (§8.3). Both refuse targets that aren't local (§12), whoever calls them.

### 16.4 The catalogue

- `database.cloneTables` becomes final: `{ fromEnv, toEnv, tables, masking: 'project' }` (the envelope's Project), `link: false`. It opens `database`'s clone dialog with the plan; it never runs on arrival.
- `database.openSqlWithPlan` becomes final (§7), built by 13.20f.
- New `database.openSnapshotDiff { diffId }`, `link: false`: `database`'s diff view, which `review`'s finding and `sites`' snapshot list open.
- `sites.openRequest { requestId }` and `review.openFinding { findingId }` keep their shapes. `review.openFinding` becomes final in 14.14's own contract PR.

### 16.5 Edits the coordinator applies to other documents

1. **`review` Phase 3 plan §3.1.6:** the review window's network capture keeps the response header `X-Request-Id` (≤ 64 characters, the `r_` pattern only) besides `content-type`; `CaptureRequest` gains `requestId: string | null`. Its §3.8 item 1 is answered by this spec's §3.3: no header from the proxy.
2. **The `sites` design §9.1 step 5:** `branch.database` gains `clone` for MySQL, MariaDB and Postgres (SQLite already has `copy`): the main site's database cloned through 13.19 (§10.1). §13's 13.19 and 13.20 rows point at this spec.
3. **The `sites` design §11:** the site view gains the **Requests** tab (§8.4) and a **Snapshots** list.
4. **The `review` design §2.3:** "Needs the capture and snapshot specs first" points at this spec.
5. **The suite principles §5.3:** workflow 11's command takes `masking`; workflow 6 and 7 name this spec.
6. **02-contracts §5:** the next free label, once 13.20a is open.

## 17. Security

The `reviewing-for-security` rows each part triggers. Every WP answers its rows with file:line in its PR.

| Row | Capture (Part A) | Snapshots (Part B) |
|---|---|---|
| 1 IPC | — (no main process change) | — |
| 2 Window | — | — |
| 3 URL | the inspector opens a captured request in the browser only for a `GET` on the site's own router URL, through `openExternal` and `isAllowedExternalUrl` | — |
| 4 HTML | bodies, mail and log lines show as text only: HTML as source, never rendered, no `v-html`, no frame | the diff's values as text |
| 5 SQL | the inspector runs no SQL; Explain goes through `database.openSqlWithPlan` and the gate (§7) | §12: reads through `checkAppReads`; writes on origin `restore`, previewed and bound to `planId`; names through `quoteIdentifier`, values through `dialect.literal()`; targets local only; `DROP DATABASE` only on {brand}'s own patterns, checked again before each |
| 6 Commands | `sites` starts PHP with argv only (`-d auto_prepend_file=<path>`, the scan folder in the environment); the hook starts nothing | WP 2.5's tools as argv; the pipe helper starts two argv processes and kills both on any failure or cancel; passwords never in argv |
| 7 Paths | spool, store and manifest under `<dataDir>/capture/sites/<siteId>/`; the core reads only `<pid>.ndjson` names, as regular files (`lstat`, no-follow), within the size cap; `capture.export` only into a `folder` grant | files under `<dataDir>/snapshots/` named by uuid, written `.part` then renamed; no path from the renderer except a grant |
| 8 Untrusted input | **the app's process is untrusted** (a fork's branch runs code nobody reviewed): spool lines are framed, capped (4 MiB a line, 64 MB a file), parsed with the contract's schema, re-redacted, and stored under the site whose folder they came from, whatever they say; a `requestId` is accepted only in its pattern. Client requests reach the worker through the router's existing limits. The page's own network records come through `review`'s window (its plan §3.1.6) | the masking rules come from the project file: a fixed list of functions, and table and column names checked against the real schema before any SQL is built; dumps stream from WP 2.5's tools; the diff reads only {brand}'s own NDJSON |
| 9 Secrets | §5.1: headers, cookies, secret-looking keys, shapes, bindings and the site's `.env` secrets redacted in the core before anything is stored; the worker's records stay in memory, the hook's spool lines about a second in a `0700` folder; the share key never recorded; the core logs counts and codes, never a URL, a body or SQL | WP 2.5's password handling (`PGPASSWORD`, the option file); secret columns never carried into a clone or shown in a diff; the clone's salt in memory only |
| 10 Dependencies | none: Node built-ins in the worker, {brand}'s own PHP files | none |

**What capture doesn't change:** the site's code runs as the user already, so it could read `<dataDir>` with or without capture. Capture adds no new privilege to the app: its spool folder is the only place {brand} reads from it, and only as bounded data.

## 18. Testing

| Test | Needs | Where it runs |
|---|---|---|
| Unit: the router's tee and shedding, `redactRecord` against a fixture corpus of secrets, spool parsing and its rotation, joins, retention, plans, the masking expressions per dialect, the diff merge | nothing | every worker, every OS |
| The hook against Laravel 10, 11 and 12 fixture apps (queries with origins, logs, exceptions through a `reportable`, mail, `JobQueued`, the manifest built with the app's own `PackageManifest`, a request with and without `X-Request-Id`, a hostile spool line) | PHP and the fixtures' `vendor/` | the Docker test environment: the `php-app` image gains three fixture apps, vendored at image build, so tests need no network |
| Snapshots per engine: SQLite, the Postgres template and dump paths, MySQL 8.4 and MariaDB 11.8 dump and load; a restore that replaces a database; the sweep after a killed snapshot | the Docker databases | `pnpm test:integration` |
| A masked clone from `pg-private` through the SSH bastions: the check, a crash in the middle (the sweep drops the staging database), cancel during the stream, nothing unmasked left in `toolTempDir` or on the server | Docker databases and bastions | `pnpm test:integration` |
| Contract: `capture.*` and `snapshots.*` against the mock and the core | the fake databases of the contract suite | every worker |
| Browser (mock): the inspector, the snapshot list, the clone dialog and its masking table, the diff view | nothing | every worker, through the check slot |
| e2e (written in the WPs, run by the daily dev run): a fixture Laravel branch site's request with a query and its origin in the inspector; Explain opens {applet.database}; a share without *Record visitors* records nothing; **Reset to clean state** from the seeded snapshot | the built app, PHP, the fixture app | the daily dev run |
| The router benchmark (§6), real Laravel apps (Livewire, Inertia, Vite), the hook on Windows and Linux, a real staging-to-local masked clone over SSH, the template path on `sites`' native Postgres | the maintainer's machine and accounts | by hand, recorded in `e2e/manual-checks.yaml` |

## 19. Work packages

Sizes as in 05 §2 (S < 1 day, M 1–3 days, L 3–5 days). The contract PR goes first. Lanes include the amendments in Q16.

| WP | Title | Lane | After | Size |
|---|---|---|---|---|
| 13.20a | Contracts: `capture.*`, `snapshots.*`, `QueryFactsSchema` shared, the catalogue's finals (§16), the mock and the contract cases | `packages/contracts`, `packages/mock-core`, core stubs, `test/contract/{capture,snapshots}.contract.ts` | — | L |
| 13.20b | The router's capture: ids, the tee, redaction, batches, shedding, the benchmark | `packages/egress/src/router/**`, `packages/core/src/applets/sites/router.ts` (its messages) | 13.20a | M |
| 13.20c | The Laravel hook: the prepend file, the manifest, the provider, the spool; `Frames` and `Bindings` shared with the code loader; `sites` starts PHP with the hook | `packages/core/src/capture/php/**`, `packages/core/src/applets/code/loader/**` (the extract), `packages/core/src/applets/sites/{detect,spawn}.ts` (argv and environment) | 13.20a | L |
| 13.20d | The capture service: spool tailing, joins, the per-site store, retention, the handlers, `CaptureApi` | `packages/core/src/capture/**` (not `php/`), its handlers | 13.20a; joins 13.20b and 13.20c as they merge | M |
| 13.20e | The inspector: the Requests tab; the query lens's pure functions moved to `packages/app/src/shared/lens/` | `packages/app/src/applets/sites/**`, the small `shared/` PR | 13.20a | M |
| 13.20f | `database.openSqlWithPlan`; `code.explainInDatabase` moves behind it | `database`'s query feature, `code`'s explain action | 13.20a | S |
| 13.19a | The snapshot engine: the store, restorable snapshots per engine, restore and remove, plans and the gate, the sweep; the job-free split of backup and restore; the pipe helper | `packages/core/src/snapshots/**`, `packages/core/src/transfer/{backup,restore,tools}/**` | 13.20a | L |
| 13.19b | Rows snapshots, the diff, `SnapshotsApi`, and `database.openSnapshotDiff`'s view | `packages/core/src/snapshots/rows/**`, `database`'s diff view | 13.19a | M |
| 13.19c | Masked clones (workflow 11): the rules, the functions per dialect, the staging flow, `database.cloneTables`' dialog | `packages/core/src/snapshots/masking/**`, `database`'s clone dialog | 13.19a | L |
| 13.19d | `sites`: the `clone` branch database, the *seeded* snapshot, **Reset to clean state** from it, the Snapshots list | `sites`' lane | 13.19a | M |
| 14.14a | Findings in the core: the bundle (the screenshot, the window's capture, `CaptureApi.forFinding`, the step diff), its store, posting as a comment or an issue; with its own contract PR (`review.findings.*`, `review.openFinding` final) | `review`'s lane | 13.20d, 13.19b, `review` Phase 3 PR 8 | L |
| 14.14b | Findings in the UI | `review`'s `pulls` feature | 14.14a's contract | M |
| 14.14c | MCP export | — | a suite MCP server, which has no spec yet | — |

**Waves** (at most three workers while disk is tight): 13.20a alone; then 13.20b, 13.20c and 13.19a; then 13.20d, 13.20e and 13.19b; then 13.20f, 13.19c and 13.19d; then 14.14a; then 14.14b.

**Requirements:** SITES-19 (13.19a–d), SITES-20 (13.20a–f), REVIEW-26 (14.14a–c), and a `database` id for workflow 11 (13.19c), which the coordinator names (Q17).

## 20. Questions for the maintainer (the build uses the default unless you say otherwise)

| # | Question | Default |
|---|---|---|
| Q1 | Capture the HTTP side in the router's worker, and Laravel's app side with {brand}'s prepend file and provider, loaded through a package manifest under `<dataDir>`, with nothing in the project changed (§4)? | Yes |
| Q2 | **Laravel facts to verify** before 13.20c: (1) `APP_PACKAGES_CACHE` moves the package manifest on Laravel 10, 11 and 12; (2) whether `artisan serve` passes `-d` settings or `PHP_INI_SCAN_DIR` to its `php -S` child, and that running `server.php` directly behaves the same; (3) `JobQueued` and the exception handler's `reportable` exist on all three | The WP's first task checks them against the three fixture apps. Where (2) fails, `sites` runs the detected `web` process as `php -S` directly |
| Q3 | The router sets `X-Request-Id` on the request and the response, replacing a client's and the app's values (§3.3)? | Yes |
| Q4 | Capture's HTTP side on for every site {brand} routes; the app side after one press per site, which restarts its PHP processes (§4.5)? | Yes |
| Q5 | Captures kept 24 hours, 256 MB a site, 1 GiB in all, with what a finding needs copied into it (§5)? | Yes |
| Q6 | Captures and snapshots not encrypted at rest: redacted or masked local data in `0700` folders (§5.3, §11)? | Yes |
| Q7 | A share records nothing unless *Record visitors* is ticked for that share (§5.4)? | Yes |
| Q8 | Snapshot, restore and clone statements use the existing origin `restore`, not a new one (§12)? | Yes |
| Q9 | `database` builds `database.openSqlWithPlan` (13.20f), and `code.explainInDatabase` moves behind it, as the query-lens design §4.7 foresaw (§7)? | Yes |
| Q10 | Restores, clones and masked copies only into `local`-tagged environments (§12)? | Yes |
| Q11 | Masking rules in the project file's `database.masking` (team-shared), with names, types and secrets detected, and a fixed list of functions (§13)? | Yes |
| Q12 | Clones from a non-local environment are always masked, and a `production` source is refused in v1 (§10.2)? | Yes |
| Q13 | `review`'s step diff runs automatically for a branch database of 64 MB or less, and is offered with its estimate above that (§14)? | Yes |
| Q14 | The Postgres template path only when no other session uses the source; {brand} never terminates sessions, and offers to stop the site's own processes instead (§10.1)? | Yes |
| Q15 | `sites`' branch database gains `clone`, and **Reset to clean state** restores the *seeded* snapshot when the migrations haven't changed (§10.1)? | Yes; `sites`' to accept in its review |
| Q16 | **Lane amendments:** 13.20b into `sites`' `router.ts`; 13.20c into `code`'s loader and `sites`' `detect.ts` and `spawn.ts`; 13.20e into `packages/app/src/shared/`; 13.20f into `database` and `code`; 13.19a into `transfer/**`; 13.19b and 13.19c into `database`'s features? | Approved |
| Q17 | Requirement ids SITES-19, SITES-20, REVIEW-26, and a `database` id for workflow 11 that you name? | Yes |

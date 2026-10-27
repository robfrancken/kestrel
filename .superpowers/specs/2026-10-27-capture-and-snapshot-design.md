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

| # | Decision | Default (questions in §17) |
|---|---|---|
| CS1 | Where the HTTP side is captured | The router's worker, for every request that reaches a site through its `*.localhost` or `.test` name (§4.2) |
| CS2 | Where the app side is captured, for Laravel | A PHP file {brand} prepends to the requests of the processes `sites` starts, which loads {brand}'s own service provider through a package manifest kept under `<dataDir>` (§4.3). Nothing in the project changes |
| CS3 | What joins the two | A `requestId` the router assigns and sends both ways as `X-Request-Id`; the hook reads it, and the review window reads it from the response (§3.3) |
| CS4 | Turning it on | The HTTP side is on for every site {brand} routes; the app side after one press per site, which restarts its processes; share visitors only when the share was started with *Record visitors* (§4.5) |
| CS5 | Retention | 24 hours and 256 MB per site, whichever comes first; what a finding needs is copied into it (§5.3) |
| CS6 | Two kinds of snapshot | *Restorable* snapshots (WP 2.5's backup formats, or a Postgres template) for 13.19 and clones; *row* snapshots (each table's rows in key order) for diffs (§9) |
| CS7 | The safety gate | Reads through `checkAppReads`; every clone, restore and masking statement through origin `restore`, previewed and approved; targets only `local`-tagged environments (§12) |
| CS8 | Masking | In a staging database on the local server, before it gets its final name; the unmasked dump deleted in a `finally`; a sweep at start drops any half-masked database (§13) |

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
- **The review window** needs no header from its proxy (`review` Phase 3 plan §3.8 item 1): its capture through the DevTools Protocol already sees each response's headers, so it keeps `X-Request-Id` besides `content-type`. That works for `https:` targets too, where the proxy only sees a `CONNECT` tunnel and could add nothing. A step's requests are then exactly the ids its capture holds. (Edit for the review Phase 3 plan, §16.)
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
  4. redacts headers, query and bodies (§5.1) in the worker, so nothing unredacted crosses to the core;
  5. posts the record to the core in a batch (every 250 ms, or 100 records).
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
   - returns at once unless `SUITE_CAPTURE_DIR` is set and the request is a web request;
   - sets `APP_PACKAGES_CACHE` to `<dataDir>/capture/sites/<siteId>/packages.php`, Laravel's own override for where it keeps its package manifest (Q2);
   - when that file is missing or older than `vendor/composer/installed.json`, builds it with the app's own `Illuminate\Foundation\PackageManifest` (so discovery and `dont-discover` work exactly as Laravel does), adds {brand}'s provider entry, and writes it to a temporary file renamed into place;
   - registers an autoloader for {brand}'s namespace only (`SuiteCapture\`), mapped to files under `<dataDir>/capture/php/`.
3. **The provider** (`SuiteCapture\CaptureServiceProvider`) listens to Laravel's events: `QueryExecuted`, `MessageLogged`, `MessageSent`, `JobQueued`, `RequestHandled`; and registers a `reportable` callback on the exception handler that records and returns, so the app's own reporting is unchanged. It reuses the code loader's `Frames` (origins) and `Bindings` (values as the database got them) classes, moved into a PHP file both include (§15, WP 13.20c).
4. **When the request ends** (the app's `terminating` callback, or at shutdown), it writes one line, `\x1e` + JSON + `\n`, to `<SUITE_CAPTURE_DIR>/<pid>.ndjson` with `LOCK_EX`, after redacting it (§5.1). Each worker process has its own file.
5. **The core** tails the spool files (`packages/core/src/capture/spool.ts`), parses each line against the contract's schema, redacts again, joins it with the router's record and stores it (§5.3). A spool file over 64 MB, or a line over 4 MiB, is cut and counted as dropped.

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

One set of rules, applied where the data is made (the router's worker, the hook) and again in the core, so a bug in one layer doesn't store a secret. The text rules are the shared ones: `redactSecretShapes(text)` in `packages/core/src/util/redact.ts` (built by `review` Phase 3 PR 8; this spec adds no second redactor) and `isSecretKeyName` in contracts; the worker and the PHP hook carry tested ports of the same patterns, held to the same fixture corpus.

| What | Rule |
|---|---|
| Headers | `Cookie`, `Set-Cookie`, `Authorization`, `Proxy-Authorization`, and any header whose name is secret-looking (`X-Api-Key`, `X-Csrf-Token`, …): the value becomes `[redacted]` |
| Query and form fields, JSON keys at any depth | a secret-looking key's value becomes `[redacted]`; `_token` (Laravel's CSRF field) too |
| Multipart | file parts: name, file name, type and size only; text parts as form fields |
| Free text (log messages, exception messages, mail bodies, bodies of other text types) | `redactSecretShapes`: bearer tokens, JWT-shaped strings, `key=value` pairs with a secret-looking key, long base64 or hex runs |
| Bindings | a string binding that looks like a secret (a bcrypt or argon hash, a JWT, a long token) becomes `[redacted]`, and the query is marked `altered`, which turns off Explain for it (§7) |
| The site's own secrets | the values of the site's `.env` keys that are secret-looking (`APP_KEY`, `DB_PASSWORD`, `MAIL_PASSWORD`, …), four characters or longer, replaced wherever they appear (`redactTexts`). The core reads them from the `.env` for this and keeps them in memory only; the hook takes them from the environment it runs in |
| The share key | never recorded: the share listener removes the key's query parameter and cookie before the record is made |

Personal data (names, email addresses, order contents) is kept, as screenshots keep it: the inspector is the developer's own view of their own local site. It never leaves the machine unless the user exports or copies it (§8.4).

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

# PERF-2: where the idle memory goes (#62)

Phase 1 of the PERF-2 work: measure and propose; no product code changed. Measured on the reference Apple M1, 8
cores, 16 GB, macOS, Electron 44.4.5, at commit 6fb4cca, 2026-10-13. Other agents loaded the machine the whole time:
1-minute load 12–49, about 4.7 GB of swap in use. Every number below is a median of 5 runs or more unless it says
otherwise; ranges are min–max.

## Summary

- **PERF-2 today:** the official benchmark passes or fails depending on the run. Built: medians 439 and 401 MB in
  two passes (runs 393–551). Packaged: medians 540 and 484 MB (runs 399–578). The per-run numbers form two groups,
  about 400 MB and about 540 MB, and nothing in the app changes between them.
- **Why it's noisy:** on macOS Electron's `workingSetSize` is the process's resident set (it equals `ps` RSS to the
  MB in every run). That counts the shared Electron Framework pages again in each of the five processes, and it drops
  whenever macOS compresses or evicts pages. The private footprint (`footprint`, Chromium's
  `private_footprint_bytes`) of the same runs varies by ±3 MB.
- **The floor:** a bare Electron 44 app with the same window (1200 × 800, hidden inset title bar, sandboxed, blank
  page) and an empty utility process measures **387 MB** (380–419) on the PERF-2 metric. Its footprint is 98 MB.
  Without the utility process it is 330 MB. The 450 MB budget leaves the app about 60 MB above the floor, so
  **400 MB is out of reach on this metric**: the floor alone is about 387.
- **What the app adds** (packaged, footprint, against the floor): renderer +68 MB, core +44, main +18, GPU +17,
  network +0. That is 245 MB of footprint against the floor's 98, and on the PERF-2 metric about 544 against 387.
- **Ranked savings** (details below). By footprint:
  1. measure without the page reload: −21 MB;
  2. the core's duplicate SQLite worker: −8 MB;
  3. load the drivers, SSH and their npm modules lazily in the core: −9 MB;
  4. a smaller V8 young generation: −13 MB;
  5. load electron-updater lazily in main: −5 MB;
  6. the core bundle as ASCII: −2 to −3 MB;
     6b. minify the renderer build: −2 to −4 MB;
  7. a smaller renderer start-up chunk: −2 MB;
  8. the composited layers in the renderer and GPU: up to −10 to −20 MB, not yet understood.

  Items 1–7 together: about **−63 MB of footprint** (245 → about 182). On the PERF-2 metric that is about **−95 MB**:
  the about-540 group falls to about 445, the about-400 group to about 320.

- **Recommendation:** do 1–6b in phase 2. That brings the median under 450 MB in most runs, but not with margin while
  the metric moves by 140 MB between runs. **Separately (a coordinator/spec decision, not phase 2 code):** gate
  PERF-2 on the private footprint, summed over processes, instead of the working set. It is what Chrome's task
  manager shows; Chromium reports it on all three OSes in the memory-infra trace; it is stable to a few MB; and it
  doesn't count the framework once per process. Today's numbers: about 245 MB packaged, about 182 MB expected after
  1–7. A footprint budget of 250 MB (≈ 450 working set today) or 200 MB (headroom after phase 2) would be a fair
  translation.

## Phase 2 results (2026-10-13)

The coordinator moved PERF-2 to the private footprint (≤ 200 MB; working set reported only) and approved items 1–6b.
Each item was measured with the probe, 3 runs (footprints vary by ±2 MB), on the built app, in this order:

| Item                                                    | Footprint after, MB | Saved, MB  | Where                                       |
| ------------------------------------------------------- | ------------------- | ---------- | ------------------------------------------- |
| start (phase 1 code, measured as PERF-2 did: reload)    | 243                 |            |                                             |
| 1. restart instead of reload (benchmark)                | 222                 | −21        | renderer                                    |
| 2. one `meta` session per connection                    | 212                 | −8 (−10)   | core: 2 SQLite workers → 1                  |
| 3. pg, pg-cursor, mysql2, ssh2 loaded on first use      | 206                 | −8 (−6)    | core: only better-sqlite3 loads idle        |
| 5. electron-updater only when checks can run            | 202                 | −5 (−4)    | main (dev, test, unpackaged builds)         |
| 6. ASCII-only main/core/worker bundles                  | 199                 | −1 to −3   | core: source strings 2 × 1.75 → 2 × 0.89 MB |
| 6b. minified renderer                                   | 196                 | −4 (−3)    | renderer: entry chunk 1.87 → 0.86 MB        |
| 4. `--max-semi-space-size=1` for renderers: **dropped** | (194–196)           | (−6 to −9) | see below                                   |

(In brackets: the change in the total, where GPU or renderer noise of ±1–2 MB moved it differently from the process
the item targets.)

- **PERF-2 now:** median **195 MB** (194–197), all five from the memory-infra trace. Light dumps into a 1 MB buffer
  are used: detailed dumps into the default buffer added about 4.5 MB to the processes they measured (trace 201.5
  vs `phys_footprint` 197 just before). Light dumps came within the noise (192.6–193.6 vs 194–195).
- **Item 4 dropped.** It saved 6–9 MB, and PERF-1, PERF-5 and PERF-7 held. PERF-3 is bimodal with and without it
  (samples of about 25–60 ms or 170–330 ms; 8 of 15 slow either way over 3 PERF-3-only A/B rounds; in 2 full passes the medians were 36/35 ms without and 326/45 ms with). But with
  the flag the pooled median was 216 ms against 131 ms, and the slow samples were slower (282–334 against
  172–300 ms). That is the "suffers" case the coordinator named, so it stays out. The patch is easy to re-apply if
  PERF-3's bimodality gets fixed.
- **Item 3's design:** the drivers and the SSH package are unchanged. The main build
  (`apps/desktop/electron.vite.config.ts`, `lazyDependencies`) gives the core bundle stand-ins from
  `apps/desktop/src/shared/lazy-module.ts` instead of a top-level `require()` for those four modules. Every
  property read, call, `new`, static and `instanceof` goes to the real module, which loads on first use. The
  Postgres, MySQL and SSH e2e and integration suites pass through them.
- **Item 5, honestly:** packaged release builds with update checks on still load electron-updater at start, as before.
  The saving shows in development, test and unpackaged builds, where checks never run. PERF-2 measures a test build.
- **PERF-1 and PERF-8 against the old baseline:** both read worse than `baselines/macos.json` on this loaded machine
  (cold start 760–1,200 ms; export 51,000–120,000 rows/s). An A/B of the phase-2 code against the code before it,
  run back to back, shows no difference: PERF-1 818/1,210 ms old vs 828/1,022 ms new; PERF-8 113k/51k old vs
  110k/120k rows/s new. The baseline was recorded at load 7.

## Items 7 and 8, after WP 3.6 (2026-10-13)

- **Item 7, smaller renderer start-up chunk: −6 MB in two steps** (renderer 67 → 65 → 63 MB; total 196 → 190 → 188).
  `BUNDLE_WHY=<package> node perf/memory/bundle-report.ts` prints the import chain that puts a package in the entry
  chunk.
  - **sql-formatter** (≈ 200 KB unminified with nearley) was in the entry only because the query feature's
    `query.format` command imported `formatTab` statically. It now imports it on first use (`QueryTab.vue`, already a
    lazy chunk, keeps its own import).
  - **The transfer overlay** (a status-bar item, so mounted from start-up) loaded all five of its dialogs. **The
    connections overlay** (mounted by the welcome view) loaded the connection form and the known-hosts manager. Each
    of those now loads the first time it opens and stays mounted after that. The opening dialog and the prompts stay
    eager: connecting needs them at once.
  - JS parsed at idle: about 1.1 → 0.94 MB (entry chunk 0.86 → 0.79 MB, minified).
  - **Left in the entry:** zod (through `@suite/contracts`, which is frozen; a contracts PR would have to split the
    schemas out of what the renderer imports at start), reka-ui, Vue, tailwind-merge (`ui-kit`'s `cn()`), vue-i18n,
    vue-sonner (the shell's toasts) and every feature's `feature.ts` (the registry needs their commands and menus at
    start).
- **PERF-1 with item 7:** an A/B on PERF-1 alone, run back to back, read 1,212 vs 1,122 ms and 1,027 vs 972 ms with
  vs without. Each "with" run happened to start at a higher load (40 vs 24, 60 vs 42); the differences are inside
  this machine's noise. PERF-1 stays within its 2,000 ms budget. Item 7 only removes start-up work: the first open
  of a dialog now reads one small local chunk.
- **Item 8, composited layers: nothing to fix.** The probe now lists what could promote layers at idle (running
  animations, `will-change`, `backdrop-filter`, 3D transforms, fixed elements, scrollers with something to scroll).
  On the welcome-plus-explorer view the list is empty. The renderer's 15.4 MB of cc tile memory is exactly one
  2400 × 1600 RGBA surface: one screen of the 1200 × 800 window at 2×, the minimum for a page painted everywhere. The
  floor's blank page reads 3.9 MB only because Chromium doesn't store solid-colour tiles. The GPU process's extra
  over the floor is the textures for that same surface.

## How it was measured

All the tools are under `perf/memory/` (measuring only; nothing in the app changes):

| Tool                                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `probe/probe.spec.ts`                 | The PERF-2 scenario: one window, one SQLite connection, 10 s idle, launched with the benchmark's flags. Then, per process: `app.getAppMetrics()`, `ps` RSS and macOS `footprint` by VM tag (V8, PartitionAlloc, other); the renderer's V8 heap before and after a GC and its parsed scripts (CDP); main's heap, spaces and `require.cache`; the core's, through the Node inspector (SIGUSR1). Optional heap snapshots (`PROBE_SNAPSHOTS=1`), a Chromium memory-infra trace (`PROBE_TRACE=1`), extra Chromium/V8 flags (`PROBE_ARGS`), restart instead of reload (`PROBE_RESTART=1`). Appends one line per run to `test-results/perf-memory/summary.jsonl`. |
| `floor/`                              | The bare Electron app the probe measures with `PROBE_FLOOR=none\|empty\|modules\|modules-worker\|only-<module>`: same Electron, window and sandboxing as the app, nothing of the app loaded.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `campaign.sh`                         | Runs configurations round-robin (one run of each per round, 5 rounds), so drifts in memory pressure fall on every configuration alike.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `summarize.ts`                        | `summary.jsonl` as the tables below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `trace-summary.ts`, `heap-summary.ts` | Allocator breakdown per process from a memory-infra trace; a heap snapshot by type, constructor and big strings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `bundle-report.ts`                    | Rebuilds the renderer with the app's own config into a temporary folder and reports each chunk's modules by package, and which chunks the entry loads statically.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

```bash
pnpm build                                                    # or pnpm package, then E2E_PACKAGED=1
caffeinate -i sh perf/memory/campaign.sh app app-restart floor-empty floor-modules
node perf/memory/summarize.ts
PROBE_RESTART=1 PROBE_TRACE=1 pnpm exec playwright test -c perf/memory/probe/playwright.config.ts
node perf/memory/trace-summary.ts test-results/perf-memory/<label>-…-memory-trace.json
```

The probe measures before it probes: its PERF-2 number and footprints come first, so attaching the debugger or the
inspector doesn't count. Its `app` configuration is the PERF-2 benchmark's scenario. It reads 541 MB (407–557), in
line with the benchmark's own runs above.

## The numbers

Working set is the PERF-2 metric (summed `workingSetSize`). Footprint is macOS `phys_footprint`: dirty private
memory, compressed included.

| Configuration                                      | Runs | Working set, MB | Footprint, MB | Core SQLite workers |
| -------------------------------------------------- | ---- | --------------- | ------------- | ------------------- |
| app (built, as PERF-2 runs it)                     | 10   | 541 (407–557)   | 243 (240–246) | 2                   |
| packaged, as PERF-2 runs it                        | 5    | 544 (510–617)   | 245 (243–246) | 2                   |
| app, restart instead of reload                     | 7    | 513 (434–610)   | 221 (220–245) | 2                   |
| packaged, restart instead of reload                | 5    | 498 (473–607)   | 220 (219–221) | 2                   |
| app, no seeding queries (still reloads)            | 5    | 522 (517–531)   | 241 (237–241) | 2                   |
| app + `--js-flags=--max-semi-space-size=1`         | 5    | 504 (466–598)   | 209 (208–211) | 2                   |
| app + `--js-flags=--optimize-for-size`             | 5    | 505 (441–598)   | 209 (209–211) | 2                   |
| app + `--enable-features=NetworkServiceInProcess2` | 5    | 500 (442–547)   | 243 (242–244) | 2                   |
| app + `--enable-features=NetworkServiceInProcess`  | 5    | 613 (410–637)   | 242 (240–245) | 2                   |
| floor, no utility process                          | 5    | 330 (319–368)   | 84            | –                   |
| floor, empty utility process                       | 6    | 387 (380–419)   | 98            | –                   |
| floor, utility loads the core's npm modules        | 5    | 405 (384–410)   | 107           | –                   |
| floor, modules + one idle worker thread            | 5    | 416 (409–464)   | 115           | –                   |
| floor, only better-sqlite3 (opens `:memory:`)      | 5    | 435 (357–436)   | 99            | –                   |
| floor, only `pg`                                   | 5    | 398 (353–438)   | 100           | –                   |
| floor, only `mysql2`                               | 5    | 432 (387–448)   | 105           | –                   |
| floor, only `ssh2`                                 | 5    | 425 (384–443)   | 103           | –                   |
| floor, electron-updater loaded in main             | 1    | 416             | 103           | –                   |

By process (medians, MB; working set / footprint):

| Configuration          | Main     | Renderer | Core     | GPU     | Network |
| ---------------------- | -------- | -------- | -------- | ------- | ------- |
| floor, empty utility   | 143 / 39 | 83 / 19  | 56 / 14  | 64 / 19 | 41 / 7  |
| app, as PERF-2 runs it | 166 / 55 | 153 / 89 | 109 / 56 | 73 / 36 | 42 / 7  |
| packaged, as PERF-2    | 164 / 57 | 152 / 87 | 111 / 58 | 74 / 36 | 42 / 7  |
| packaged, restart      | 156 / 55 | 136 / 66 | 95 / 56  | 72 / 36 | 41 / 7  |
| app + max-semi-space 1 | 160 / 50 | 134 / 63 | 98 / 54  | 72 / 35 | 41 / 7  |

**Noise.** The working-set ranges above are typical: 100–200 MB wide within one configuration, and they move with
the machine's memory pressure rather than with the app. A calmer moment shows the other side: at load 12, the floor
read 433 MB and the app (restart) 610 MB, with the same footprints (98 and 222 MB). Configurations measured in the
same rounds still differ by up to 40 MB in their medians where their footprints are identical (the two network flags, for example). Footprints
were the same to ±3 MB across every round. So every saving below is measured by footprint. Its working-set effect
is estimated: about 1× the footprint for heap memory, more for loaded code (which also maps clean pages).

## Each process

### Renderer: 87–89 MB footprint (floor 19), 152 MB working set

The memory-infra trace (restart scenario; floor in brackets): malloc 36 MB [12], V8 31 MB [5], cc tiles 15 MB [4],
the web cache's script resources 5 MB [0], Blink GC 3 MB.

- **V8: 31 MB, of which about 11 MB is live.** The JS heap holds 11–12 MB after a GC. `Runtime.getHeapUsage` shows
  37 MB committed before the GC and 11.5 MB after. Most of the rest is the young generation grown during start-up
  and not given back after 10 s. A heap snapshot (17 MB in all) is mostly code (4.3 MB), the external script
  sources (4.5 MB) and strings; no single app object stands out.
- **The page reload costs about 20 MB.** PERF-2 seeds the database over a core client, then reloads the window so
  the welcome view lists the connection (`connectInUi`). After the reload the renderer still carries the first
  page's heap and caches: 87–89 MB of footprint with the reload, 66–71 MB when the app is quit and started again
  instead. A user who starts the app and opens a connection never reloads.
- **Start-up JavaScript: about 2.5 MB parsed at idle, unminified.** electron-vite leaves the renderer unminified, so
  the entry chunk is 1.87 MB of readable code (about 0.9 MB minified). The rest are small chunks;
  `TransferOverlay` (118 KB) and `ConnectionsOverlay` (92 KB) are the biggest. CodeMirror (`SqlEditorImpl`, 917 KB)
  and the 1.8 MB `@suite/ui-kit` barrel chunk are **not** loaded at idle: the lazy loading already works. The entry
  holds zod (262 KB unminified), reka-ui (229 KB), sql-formatter with nearley (199 KB), Vue (about 210 KB),
  tailwind-merge (100 KB) and vue-i18n with intlify (128 KB). Parsed JavaScript costs about 3–4× its size here
  (the source in the web cache, the external string, bytecode).
- **cc tile memory 15.4 MB, against 3.9 MB for the floor's blank page.** 15.4 MB is exactly one 2400 × 1600 RGBA
  surface: the window at 2× drawn about four times over by composited layers. The CDP layer-tree query returned no
  layers, so which elements are promoted (an animation, `will-change`, `backdrop-filter`, sticky or overflow
  layers) is still open. The GPU process shows the same thing (below).

### Core (utility process): 56–58 MB footprint (floor 14), 110 MB working set

- **Two SQLite worker threads for one connection, about 8 MB footprint each** (floor: one idle worker +8 MB). They
  appear without the seeding queries and after a restart too. Cause (code reading, to confirm with a test): the
  connection's `meta` session is adopted under the configured database, `null` for SQLite
  (`connection-manager.ts` → `runtime.adopt(meta)`). The explorer then asks for `meta` on
  `currentDatabase()`, `'main'` (`schema/service.ts`). For an engine without in-session database switching, the
  slot key includes the database (`connection-runtime.ts` `slot()`), so `"\0meta"` and `"main\0meta"` are two
  sessions, and a second worker opens. Postgres connections saved without a database probably hit the same thing
  (one extra server connection, not a thread).
- **npm modules loaded at start: +9 MB footprint, about +20 MB working set** (floor: empty → modules). The core
  `require`s `pg`, `pg-cursor`, `mysql2` and `ssh2` at start (the drivers' top-level imports, all three drivers
  registered eagerly through `import.meta.glob(..., { eager: true })`, and `@suite/ssh`). Alone: `mysql2` +7,
  `ssh2` +5, `pg` +2, `better-sqlite3` +1 MB footprint. With only SQLite open, the core needs none of them except
  better-sqlite3.
- **V8 heap:** 12.7 MB used after a GC (23 MB committed before it). The heap snapshot holds a 16 MB ArrayBuffer.
  Its backing store is mostly untouched zero pages: neither the footprint nor the working set shows 16 MB. Its retainer
  is a minified module scope with `assert` closures. It is most likely `ssh2`'s (loading `ssh2` alone in plain Node
  adds 16.5 MB RSS), so item 3 would remove it too; not confirmed.
- **The core bundle is held as a two-byte string, twice.** `out/main/core.js` (921 KB) contains 22 non-ASCII bytes
  (typographic quotes in messages). V8 then stores the whole source as UTF-16: two 1.75 MB strings in the heap
  snapshot. Escaping those characters at build time keeps the source one-byte: −1.7 to −2.6 MB.
- Worker threads also count in the core's V8 total (V8 37 MB dirty, against 12.7 MB of main-isolate heap).

### Main process: 55–57 MB footprint (floor 39), 164 MB working set

- V8 17–18 MB [floor 7–9], malloc 27 MB [25]. JS heap 8–11 MB, 166 modules in `require.cache`.
- **electron-updater** and its dependencies load at start (`fs-extra`, `js-yaml`, `semver`, `lodash.*`, `sax`,
  `builder-util-runtime`, `debug`): +5 MB footprint, about +7 MB working set (floor with it, 1 run; footprints don't
  vary). The updater needs none of it until its first check. Test builds (`SUITE_TEST=1`) don't check at all.
- The shared `handshake` chunk (269 KB, zod and the contracts) is also loaded in main. It is small next to the
  above.

### GPU process: 36 MB footprint (floor 19), 73 MB working set

- Trace: shared images 44 MB in both (the window's swap chain). ANGLE 17 MB against 5 MB for the floor, and
  IOAccelerator 12 MB against 3 MB: the extra layers from the renderer (above), drawn as GPU textures.
- Options, for the record only: turning hardware acceleration off is not acceptable as a default. `backgroundThrottling`
  doesn't apply to a window in front. The real lever is fewer composited layers in the renderer (item 8).

### Network service: 7 MB footprint, 41 MB working set: the floor

Nothing of the app's runs in it. Neither `NetworkServiceInProcess2` nor `NetworkServiceInProcess` folds it into the
main process in Electron 44: the process stays, and the footprint doesn't move. No saving here.

## Candidate savings, ranked

Estimates are from the measurements above: footprint measured, working set estimated (WS).

| #   | Saving                                                                                                                                                                                                                                                                                              | Footprint                                                           | WS (est.)                                             | Risk                                                                                                                                                                                                               | Files                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Measure without the reload.** PERF-2 seeds, then quits and starts the app again (or seeds before the first launch) instead of reloading the window: the scenario 04 §6 describes, without a leftover page.                                                                                        | −21 (renderer)                                                      | −30 to −45 (measured medians −28 built, −46 packaged) | Low. A benchmark change, not an app change; the baseline moves.                                                                                                                                                    | `perf/bench/perf-2-idle-memory.ts`, `perf/bench/harness.ts`                                                                                                                |
| 2   | **One `meta` session per connection.** Key the adopted `meta` session by the database `session()` will be asked for (`currentDatabase()`, or normalise `null` to it in `slot()`). Removes the second SQLite worker (and a second Postgres connection when no database is saved).                    | −8 (core)                                                           | −10 to −20                                            | Low to medium: session identity is core logic. A regression test can assert one worker / one session after connect and expand.                                                                                     | `packages/core/src/runtime/connection-runtime.ts`, `packages/core/src/runtime/connection-manager.ts` (+ test)                                                              |
| 3   | **Lazy driver modules.** The drivers import `pg`, `pg-cursor`, `mysql2` and the SSH package `ssh2` only when they connect (`await import()` in `connect`/`cancel`), so the registry keeps listing every driver but loads none of their npm modules until used.                                      | −9 (core, SQLite only)                                              | −20                                                   | Low to medium. The first connect of an engine pays a few ms of load; PERF-1 (start-up) improves slightly. The driver packages are outside a perf PR's usual lane: needs the coordinator's OK.                      | `packages/driver-postgres/src/{connect,execute,cancel}.ts`, `packages/driver-mysql/src/connect.ts`, `packages/ssh/src/tunnel/*`, `packages/core/src/runtime/tunnel.ts`     |
| 4   | **Smaller V8 young generation** in renderer and main: `app.commandLine.appendSwitch('js-flags', '--max-semi-space-size=1')` (or `--optimize-for-size`, measured the same).                                                                                                                          | −13 (renderer −8, main −4)                                          | −10 to −15                                            | Medium: more frequent scavenges while scrolling and streaming. Must re-check PERF-3, PERF-5 and PERF-7 before keeping it. Doesn't reach the core (its own V8; `execArgv` would be the equivalent there, untested). | `apps/desktop/src/main/index.ts`                                                                                                                                           |
| 5   | **Lazy electron-updater.** `import('electron-updater')` on the first check, after the window is up; never in test or unpackaged builds.                                                                                                                                                             | −5 (main)                                                           | −7                                                    | Low. Updater tests may need the import awaited.                                                                                                                                                                    | `apps/desktop/src/main/updater/index.ts`                                                                                                                                   |
| 6   | **ASCII-only main/core bundles.** `esbuild: { charset: 'ascii' }` for the main build (or escaping the 22 characters), so V8 keeps `core.js` one-byte.                                                                                                                                               | −2 to −3 (core)                                                     | −2 to −3                                              | Very low.                                                                                                                                                                                                          | `apps/desktop/electron.vite.config.ts`                                                                                                                                     |
| 6b  | **Minify the renderer build** (`build.minify` for the renderer; electron-vite leaves it off, so the shipped entry is 1.87 MB of readable code where minified it is about 0.9 MB). Also helps PERF-1 (less to parse). Main and core could follow; their stack traces stay readable with source maps. | −2 to −4 (renderer: web cache and the external source string halve) | −3 to −5                                              | Low. Error stacks from the renderer get minified names unless source maps ship.                                                                                                                                    | `apps/desktop/electron.vite.config.ts`                                                                                                                                     |
| 7   | **Smaller renderer entry.** sql-formatter + nearley only when formatting; `TransferOverlay` only when a transfer opens; check why zod's schemas are built in the renderer at start (results aren't validated outside tests).                                                                        | −2 (renderer; about 0.5 MB JS)                                      | −2 to −3                                              | Low, but these files are WP 3.6's this week: wait for it to merge.                                                                                                                                                 | `packages/sql-tools/src/format.ts` and its callers, `packages/app/src/applets/database/features/transfer/feature.ts`, `packages/app/src/applets/database/features/query/*` |
| 8   | **Fewer composited layers.** Find what makes the renderer raster about 4 screens of tiles at idle, and remove the promotion where it isn't needed.                                                                                                                                                  | up to −10 to −20 (renderer + GPU), unproven                         | up to −15 to −25                                      | Unknown until the layers are found (DevTools Layers panel on the welcome + explorer view).                                                                                                                         | likely `packages/ui-kit` or `packages/app` styles; WP 3.6 territory                                                                                                        |

Not worth doing: the network service (above); worker `resourceLimits` for the SQLite workers (untested, at most a
few MB once item 2 leaves one worker); disabling hardware acceleration (not acceptable).

## Which combination reaches the budget

On the PERF-2 metric, starting from the packaged runs (about 540 in the high group, about 400 in the low one):

| After                                             | Footprint | PERF-2, high group | PERF-2, low group |
| ------------------------------------------------- | --------- | ------------------ | ----------------- |
| today                                             | 245       | ~540               | ~400              |
| 1 (benchmark)                                     | 224       | ~500               | ~370              |
| 1 + 2 + 3 + 5 + 6 + 6b (no risk to other budgets) | ~195      | ~455               | ~330              |
| + 4 (V8 flag, if PERF-5/7 hold)                   | ~182–184  | ~440–445           | ~320              |
| + 7                                               | ~180–182  | ~440               | ~318              |
| + 8 (if it pans out)                              | ~162–172  | ~415–425           | ~300              |

- **≤ 450 MB:** 1 + 2 + 3 + 5 + 6 + 6b + 4 gets the high group to about 440–445 and every run in the low group well under.
  The median depends on which group the runs land in, which today is the machine's choice. Without item 8 there is
  no margin in the high group.
- **400 MB is not reachable on the working-set metric.** The bare Electron floor with an empty utility process is
  already 387 MB (380–419) on this machine.
- **On the private footprint**, items 1–7 take the app from 245 to about 182 MB against a floor of 98. This is the
  number that changes when the app changes. I recommend the coordinator consider moving PERF-2 to it (a change to
  00 §6 / `perf/budgets.ts` and the benchmark, with Chromium's `private_footprint_bytes` from a memory-infra dump
  as the cross-platform source) before tuning the app against a metric that moves 140 MB on its own.

## Phase 2 order

2, 3, 5, 6 and 6b first: core, drivers and main; no WP 3.6 overlap; each verified by the probe's footprint. Then 1
(benchmark) and re-baseline. Then 4 with PERF-3/5/7 re-run. Then 7 and 8 once WP 3.6 has merged.

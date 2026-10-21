# Desktop end-to-end tests

Playwright drives the real Electron app (`_electron`) against real databases (WP 2.9). Each test gets a fresh app
with its own data directory, its own databases, and a typed core client for seeding and assertions.

```
e2e/
  fixtures/     app.ts (the `test` to import), the core-client bridge, artifacts, data directories
  seed/         connections, per-test databases, fixture SQL, SSH host keys
  pages/        page objects, one per area
  requires.ts   what a spec needs from the machine
  specs/        the flows (no fixed sleeps: lint enforces it)
  self-tests/   tests of the harness itself
```

## Run it locally

```bash
pnpm build && pnpm test:e2e                      # the built app (two workers)
pnpm package && E2E_PACKAGED=1 pnpm test:e2e     # the packaged app
pnpm test:e2e e2e/specs                          # only the flows
pnpm test:e2e --workers=4 --retries=1            # Playwright's flags pass through
SUITE_TEST_WINDOWS=shown pnpm test:e2e           # watch the windows (hidden by default)
pnpm test:env:up                                 # Postgres, MySQL, MariaDB and the SSH bastions (Docker)
```

Without Docker, specs that need a server or SSH are skipped and say why. To use natively installed servers instead
(what the macOS and Windows CI jobs do), point the specs at them:

```bash
E2E_POSTGRES_URL=postgres://postgres:secret@127.0.0.1:5432 \
E2E_MYSQL_URL=mysql://root:secret@127.0.0.1:3306 pnpm test:e2e
```

| Variable                                               | Effect                                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `E2E_PACKAGED=1`                                       | Run the app `pnpm package` built instead of `pnpm build`'s                       |
| `E2E_POSTGRES_URL`, `E2E_MYSQL_URL`, `E2E_MARIADB_URL` | Servers to use instead of the Docker ones                                        |
| `E2E_REQUIRE=postgres,ssh`                             | Fail, rather than skip, specs whose listed requirements are missing (CI sets it) |
| `E2E_QUARANTINE=1`                                     | Also run `@quarantine` tests                                                     |
| `E2E_SELFTEST_FAIL=1`                                  | Run the self-test that fails on purpose, to look at its artifacts                |
| `SUITE_TEST_WINDOWS=hidden\|inactive\|shown`           | How the app's windows appear (below); `hidden` by default                        |

A failed test keeps its artifacts in `test-results/<test>/`: the app's trace (`pnpm exec playwright show-trace
test-results/…/app-trace.zip`), a screenshot and a video of every window, and the app's `main.log` and `core.log`.
CI uploads them.

### Windows stay hidden

A run doesn't take over the screen: the app never shows or focuses its windows, and on macOS it has no Dock icon and
never becomes the active app. The windows still render, so screenshots, videos and traces work. Set
`SUITE_TEST_WINDOWS` to see them:

| Value              | Windows                                                          |
| ------------------ | ---------------------------------------------------------------- |
| `hidden` (default) | Never shown or focused; no OS notifications                      |
| `inactive`         | Shown without taking focus; the app never becomes the active one |
| `shown`            | Shown and focused as in a normal run, to watch or debug a run    |

The mode applies only to test builds (`SUITE_TEST=1`). A spec can't rely on the window having OS focus; the
`focusWindow` main hook focuses the page without showing the window.

## Write a spec

```ts
import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { loadFixture } from '../seed/fixtures';

test.use({ requires: ['postgres'] }); // skipped, with the reason, where Postgres isn't available

test('opens a seeded table', async ({ page, core, pick, databases }) => {
  const { welcome, explorer } = pagesFor(page);
  const connection = await sqliteConnection(core, pick, { name: 'shop' }); // picks its file as the user would
  await loadFixture(core, connection.id, 'sqlite');
  const pg = await databases.create('postgres'); // a fresh suite_… database, dropped after the test
  await loadFixture(core, pg.connection.id, 'postgres');
  await reloadApp(page); // the UI reads connections at start-up
  await welcome.connect('shop');
  await explorer.expectConnected('shop');
});
```

- **Fixtures** (`fixtures/app.ts`): `page` (the first window, welcome view interactive), `core` (a typed
  `@suite/rpc` client over a window port, with result validation), `app` (the `ElectronApplication`), `mainHook`
  (the main process's test hooks, e.g. `clipboardText`), `pick` (picks paths in the main process's dialogs, as the
  user does), `dataDir`, and `databases` (per-test databases).
- **Paths come from the dialogs.** The core uses a saved file or folder (a SQLite file, a TLS file or SSH key, a
  Project folder, a file to import or restore) only where the user picked it in one of the main process's dialogs,
  for that use, and never inside the app's own folders, `dataDir` among them. Put such files in `userFolder()`. A
  spec that seeds one through `core` picks it first, `await pick('key', [keyFile])`; one that drives a Browse… button
  answers its dialog with `stubFileDialogs(app, …)` (`fixtures/dialogs.ts`).
- **Seed through `core`, then act through the page objects.** Seeding helpers save connections with safe mode off
  and stored passwords; pass your own draft fields to test the safety gate or prompts. The UI doesn't hear about
  connections saved after it started: call `reloadApp(page)` before you use them in the UI.
- **Requirements:** `sqlite`, `postgres`, `mysql`, `mariadb`, `ssh`. Linux CI has them all; macOS and Windows CI
  have `sqlite`, `postgres` and `mysql`.
- **Fixture data:** `suite_customers` (3 rows) and `suite_orders` (3 rows) on every engine, named like the drivers'
  conformance objects.
- **Isolation:** never share files, connections or databases between tests; tests run in parallel.
- **No fixed sleeps.** Wait for a condition: `await expect(locator).toBeVisible()`, `await expect.poll(fn)`.
  `waitForTimeout`, `setTimeout` and `sleep` fail lint in `e2e/specs/`.

## Page objects

`pagesFor(page)` returns one of each: `shell` (tabs, palette, sidebar and panels, status bar), `welcome`, `form`
(the connection form), `explorer`, `openAnything`, `grid`, `editor`, `confirm` (the shell's dialog), `reviewSql`
(the safety gate's confirmation), `prompts` (host key, secret, keyboard-interactive), `jobs` and `settings`.

- Find elements by `data-testid` (`page.getByTestId`) or by role (`getByRole`), never by CSS class or DOM shape.
  Where a component offers neither, the page object reads the closest stable attribute in one method and specs
  call that method (the grid's ARIA indexes, CodeMirror's lint marker).
- Methods are user actions (`newConnection`, `connect`, `edit`, `run`) and wait for their own outcome, so specs
  read as steps. Return locators for anything a spec asserts on.
- One file per area in `pages/`; add the class to `pages/index.ts`. Missing test ids belong in the component, in
  the work package that owns it.

## Coverage

Every requirement in 00-product §4, and every performance budget in §6, maps to specs here, a perf benchmark
(`perf/bench/perf-<n>-*.ts`, WP 3.3) or a manual check. [`TRACEABILITY.md`](TRACEABILITY.md) is the matrix (WP 3.2).

- **Tag each test with the IDs it proves**, as worded in 00 §4: `test('…', { tag: ['@CONN-5'] }, …)`. Declare
  what it needs with `requires`, as above; the matrix derives the OSes from it (SSH and MariaDB run on Linux only).
  A need `requires` can't express, such as the Docker environment's TLS certificates, goes in an `os` annotation:
  `annotation: { type: 'os', description: 'Linux' }`.
- **A spec that finds a product bug** is written anyway and marked `test.fail(title, { tag, annotation: { type:
'bug', description: '…' } }, …)`; the matrix lists it under "Expected failures". When the bug is fixed the test
  passes, the run fails, and the `fail` comes off. An intermittent bug gets `test.fixme` with the same annotation,
  since an expected failure that sometimes passes would fail the run.
- **Manual checks** are the exception, for what can't be automated (an OS secret-store item, signing, VoiceOver).
  They live in [`manual-checks.yaml`](manual-checks.yaml) with concrete steps, the date and version they were walked
  on, and the OSes.
- `requirements.json` (in `traceability/`) is the ID list, extracted from 00-product.md and the applet designs
  (`2026-10-20-<applet>-applet-design.md`) with `node e2e/traceability/extract-requirements.ts [<specs folder>]`;
  update it when a spec's requirements change. An applet requirement of a later phase that nothing covers yet is
  listed as planned and not required; tag its spec once that phase is built.
- `pnpm e2e:trace` regenerates the matrix: run it after adding, removing or retagging a test, or editing the manual checks, and commit the result. `pnpm e2e:trace:check` fails when an ID has no spec, manual check or
  benchmark, when a tag names no requirement, or when the committed matrix is out of date; CI runs it.
- Shared steps (open a seeded connection, stub native file dialogs, record what the app copies, launch a second app
  with its own arguments or environment) are in `specs/helpers.ts`.

## Flaky tests

CI retries a failed test once. A test that is still flaky gets the `@quarantine` tag and a tracking issue:

```ts
test('…', { tag: '@quarantine', annotation: { type: 'issue', description: 'https://github.com/…/issues/123' } }, …);
```

Quarantined tests are skipped (a test tagged without an issue link fails), and run nightly for information
(`E2E_QUARANTINE=1`). Fix the cause and remove the tag.

## CI

`.github/workflows/e2e.yml` runs on pull requests labelled `e2e`, pushes to `main` and nightly, on Linux (Docker
environment, under `xvfb-run`), macOS and Windows (Postgres 18 and MySQL 8.4 from setup actions), in two shards per
OS. A separate job runs `pnpm e2e:trace:check` and uploads the matrix.

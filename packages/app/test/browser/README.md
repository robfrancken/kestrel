# The app's browser suite

Playwright flows for the app in Chromium against the mock core (spec 04 §2.4). Two projects in the root `playwright.config.ts` run them:

| Project        | Runs                                         | Workers                                            |
| -------------- | -------------------------------------------- | -------------------------------------------------- |
| `browser`      | every spec, except tests tagged `@perf`      | `SUITE_CHECK_JOBS`, else 3, every test in parallel |
| `browser-perf` | tests tagged `@perf`, after `browser` passes | 1                                                  |

```bash
pnpm --filter @suite/app test:web                                            # both projects
# From the repository root (filters go before --project):
pnpm exec playwright test explorer.spec.ts --project browser                 # one file
pnpm exec playwright test explorer.spec.ts --project browser-perf --no-deps  # its @perf tests, without the whole browser project first
```

`browser-perf` depends on `browser`, so naming it on the command line runs the whole `browser` project first, unfiltered, unless you pass `--no-deps`. If a `browser` test fails, the `@perf` tests don't run.

## Writing a spec

- Import `test` from `./_harness` (not `@playwright/test`) and read the dev server in `beforeAll`:

  ```ts
  let app: MockApp;
  test.beforeAll(({ mockApp }) => {
    app = mockApp;
  });
  ```

  `mockApp` is one Vite dev server per worker, shared by every file that worker runs, with a dependency cache of its own (`node_modules/.vite-browser-test/<worker>`).

- Tests run in parallel, in any order and in different workers, even within a file. Each starts from `openApp`, which clears the mock's `localStorage`; nothing carries over from another test.
- Write files with `testInfo.outputPath(…)`, or under `test-results/` with a name only that test uses.
- Never race the app's own timers (a mock job that ends after 2 seconds, a toast that fades): a parallel run slows every key press. Stop the page's clock instead (`page.clock`), as `a11y/keyboard-transfer.spec.ts` does while it tabs to a running job's status item.

## Timing and memory budgets: `@perf`

A test that measures time or memory (a load, scroll or filter budget, long main-thread tasks, a heap size, frame timings) gets the `@perf` tag, with a comment saying what it measures:

```ts
// @perf: it measures load, scroll and filter times, so it runs alone.
test('a 10,000-table schema loads, scrolls and filters within budget', { tag: '@perf' }, async ({ page }) => {
```

`browser` skips `@perf` tests and `browser-perf` runs only them, one at a time, after the rest of the suite, so a budget is measured with nothing else from this suite running. A test that passes alone but fails in parallel isn't tagged to hide it: fix what it shares with other tests. Tag it only if it measures time or memory, or if its work is heavy enough to time out while other tests run, and say why in the comment.

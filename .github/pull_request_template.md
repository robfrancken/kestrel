<!-- Title: Conventional Commits, e.g. "feat(grid): column pinning". -->

## What and why

<!-- What this changes, and why. Link the issue or work package. -->

**Requirement IDs:** <!-- e.g. GRID-4, SAFE-2, or "none" -->

## Definition of Done

- [ ] Every acceptance criterion is met and covered by an automated test (or the manual check is described below).
- [ ] `pnpm lint`, `pnpm typecheck` and `pnpm test` pass locally.
- [ ] Changes stay inside the work package's owned and may-touch paths.
- [ ] No contract changes (`packages/contracts`, `packages/rpc`, `packages/driver-api`), or this PR is the contract change.
- [ ] RPC contract tests pass against the core for any namespace implemented here; mock-core differences are fixed or listed below.
- [ ] Interface work: light and dark screenshots attached, keyboard-only walkthrough done, `data-testid`s present, all text in locale files with the product written `{brand}`.
- [ ] The package or feature README describes the public API, the commands it registers and how to run it.
- [ ] Performance-sensitive paths have a benchmark or a note on their complexity.
- [ ] No `TODO` without a linked issue.
- [ ] Added or changed a command or its keys? `pnpm docs:commands` run and the result committed.

## How to check it

<!-- Commands to run, screens to open, and anything checked by hand. Note which OSes you tested on. -->

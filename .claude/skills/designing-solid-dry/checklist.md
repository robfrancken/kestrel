# SOLID / DRY review checklist

Run through this list against your diff before opening a PR. Each item names the fix.

## Duplication

- [ ] For every new function: did you search for an existing one, including synonyms? (`grep -rn "toSuiteError\|formatBytes\|relativeTime" packages/`). Places to look: `@suite/contracts` (error helpers, schemas), `packages/app/src/shared/` (components, grid, edits), `@suite/sql-tools`, `@suite/ui-kit`, `packages/core/src/importers/common.ts`, `packages/core/src/runtime/table/statements.ts`.
- [ ] No block of 5 or more lines appears twice in the diff, or once in the diff and once in the codebase. Extract it into a function both callers use.
- [ ] Duplication you found **outside your lane** is reported in the PR body ("follow-up: X is duplicated in A, B, C"), not fixed and not copied again.
- [ ] Same-looking code that changes for different reasons (for example two engines' quoting rules) stays separate. DRY is about knowledge, not characters.

## Rule of three

- [ ] Each new abstract class, registry, factory, plugin system or generic type parameter has at least three real callers in this diff or on main. Otherwise, inline it or use a plain function.
- [ ] No singleton or module-level mutable registry. Pass dependencies in.
- [ ] No `any` in a generic "extensible" API. A narrower type usually means the abstraction isn't needed.

## Responsibilities

- [ ] Core handlers stay thin: read params, call one runtime or service function, return. Compare `handlers/query.ts`.
- [ ] Parsing, I/O, formatting and caching live in separate functions, and pure parts are unit-tested without I/O.
- [ ] Presentation (colours, relative times, i18n) happens in the renderer, not in the core.
- [ ] A file you grew past ~300 lines: say why, or split it by responsibility (`runtime/query/runner.ts` is already over 500, so add new behaviour beside it, not inside it).

## Dependencies

- [ ] Core code gets `services` / `ctx` and never reads `process.env`, opens its own store or logger, or constructs `ssh2.Client`, a driver or `child_process` directly. SSH goes through the runtime (tunnels, host keys), SQL through connections + the safety gate.
- [ ] Functions take the narrowest slice they use (`Pick<CoreServices, …>`, `RuntimeDeps`).
- [ ] Tests fake seams (`RuntimeOverrides`, mock-core), not modules (`vi.mock` of internals).

## Boundaries (lint catches some, not all)

- [ ] No feature → feature or applet → applet import, including relative `../../other-feature/...` paths.
- [ ] Nothing new in `packages/contracts`, `packages/rpc` or `packages/driver-api` on a feature branch. A helper over a contract type goes in `shared/` or a non-contract package.
- [ ] Changes to `packages/app/src/shared/**` in their own small PR (WP 0.4 owns it).
- [ ] A new package is added to `tools/eslint-plugin/src/policy.js`.

## Example: same need, two features

Wrong: `job-log` imports `../../history/composables/relative-time`.
Wrong: `job-log` pastes its own copy "to stay in lane".
Right: a small PR adds `packages/app/src/shared/format/relative-time.ts` (using `Intl.RelativeTimeFormat`) with a test. Both features import it, and each feature PR depends on that one.

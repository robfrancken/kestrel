# FreeTable — instructions for coding agents

FreeTable is a free, open-source (MIT) desktop database client for macOS, Windows and Linux: Electron + Vue 3 + TypeScript, pnpm monorepo. The full design lives in [docs/superpowers/specs/2026-09-30-freetable/](docs/superpowers/specs/2026-09-30-freetable/README.md). `docs/superpowers` isn't in git: it's the maintainer's planning folder, and each worktree gets it as a symlink to the main checkout's copy.

## Before you change anything

1. Read the spec's `README.md`, then `00`–`04`, then the work-package file (`wp/<id>-*.md`) you were given.
2. If there is an implementation plan for your work package in `docs/superpowers/plans/`, follow it task by task, writing tests first.

## Rules that are never optional

- **Stay in your lane.** Change only the paths your work package **owns** or **may touch** (listed in its file and in `05-work-plan.md` §4). If you need anything else changed, stop and say what and why.
- **In a worktree, `docs/superpowers/` is read-only.** The link writes straight into the maintainer's only copy, and no commit or PR would show the change. Never edit, move or delete anything in it. If the spec or a plan looks wrong, stop and say what and why.
- **Contracts are frozen.** Never edit `packages/contracts`, `packages/rpc` or `packages/driver-api` inside a feature branch. Contract changes go in their own PR (`02-contracts.md` §12).
- **UI components:** use only the `Common*` wrappers from `@freetable/ui-kit`. Never import shadcn-vue components (`@freetable/ui-kit/ui/**`) outside `packages/ui-kit/src/common/`.
- **Features never import each other.** They cooperate through command ids, shell services and core data (`03-ui-conventions.md` §5).
- **Every path that runs SQL goes through the core's safety gate.** Secrets never reach the renderer, logs or error messages.
- **All user-facing text** goes in the feature's `locales/en.json`. Every interactive element gets a `data-testid`.
- **Definition of Done** (`04-quality.md` §8) before opening a PR. PR titles use Conventional Commits and list the requirement IDs covered.

## Commands

The scaffold work package (WP 0.1) fills in this section with the real commands, for example:

- `pnpm install`: install dependencies
- `pnpm dev`: run the desktop app (isolated data directory per worktree)
- `pnpm --filter @freetable/app dev`: run the UI in a browser against the mock core
- `pnpm lint` / `pnpm typecheck` / `pnpm test`
- `pnpm test:env:up`: start the shared Docker test databases and SSH bastions

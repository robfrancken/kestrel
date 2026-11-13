# {brand} — instructions for coding agents

{brand} is a free, open-source (MIT) suite of desktop developer tools ("applets": `database` first, then `code`, `sites`, `deploy`, `review` and `monitor`; their display names live in `packages/brand/brand.json`) for macOS, Windows and Linux: Electron + Vue 3 + TypeScript, pnpm monorepo. The product name isn't final: it lives only in `packages/brand/brand.json`, and docs write `{brand}` in its place. The internal code name is `suite` (`@suite/*`, `window.suite`, `SUITE_*`). The full design lives in [docs/superpowers/specs/2026-09-30-suite/](docs/superpowers/specs/2026-09-30-suite/README.md). `docs/superpowers` isn't in git: it's the maintainer's planning folder, and each worktree gets it as a symlink to the main checkout's copy.

## Before you change anything

1. Read the spec's `README.md`, then `00`–`04`, then the work-package file (`wp/<id>-*.md`) you were given.
2. If there is an implementation plan for your work package in `docs/superpowers/plans/`, follow it task by task, writing tests first.

## Rules that are never optional

- **Stay in your lane.** Change only the paths your work package **owns** or **may touch** (listed in its file and in `05-work-plan.md` §4). If you need anything else changed, stop and say what and why.
- **In a worktree, `docs/superpowers/` is read-only.** The link writes straight into the maintainer's only copy, and no commit or PR would show the change. Never edit, move or delete anything in it. If the spec or a plan looks wrong, stop and say what and why.
- **Contracts are frozen.** Never edit `packages/contracts`, `packages/rpc` or `packages/driver-api` inside a feature branch. Contract changes go in their own PR (`02-contracts.md` §12).
- **UI components:** use only the `Common*` wrappers from `@suite/ui-kit`. Never import shadcn-vue components (`@suite/ui-kit/ui/**`) outside `packages/ui-kit/src/common/`.
- **Features never import each other.** They cooperate through command ids, shell services and core data (`03-ui-conventions.md` §5).
- **Imports:** same folder or sibling stays relative (`./x`, `../x`); deeper uses the package's own `#<pkg>/` prefix (`#app/shell/types`); other packages use `@suite/<pkg>`. After merging main, run `pnpm lint:fix`, which rewrites deep relative imports (`suite/no-deep-relative`).
- **Every path that runs SQL goes through the core's safety gate.** Secrets never reach the renderer, logs or error messages.
- **Never write the product name.** Code reads it from `@suite/brand` (`brand.name`, `withBrand('{brand} …')`); text and docs write `{brand}`, except the reader-facing files listed in `BRAND_READER_FILES` (`scripts/brand.mjs`: the READMEs, CONTRIBUTING.md, SECURITY.md, the issue templates and a few more), which use the real names. `pnpm lint` runs `pnpm brand:check`, which fails on the literal name anywhere outside those files, `packages/brand/brand.json`, `LICENSE` and `CHANGELOG.md`, and on a placeholder or an outdated name in a reader-facing file. After changing `brand.json`, run `pnpm brand:rename`.
- **Applet ids are permanent; applet names come from `brand.json`.** The ids are `database`, `code`, `sites`, `deploy`, `review` and `monitor`: folders, saved state, settings, commands, locale keys and `data-testid`s use them. The display names and descriptors live only in `packages/brand/brand.json`. Code reads them from `@suite/brand` (`appletName(id)`, `appletTitle(id)`, `appletFullTitle(id)`); locale strings and docs write `{applet.<id>}`, `{applet.<id>.descriptor}` or `{applet.<id>.title}` (the reader-facing files use the real names, as above). `pnpm brand:check` fails on an applet name too.
- **New or updated dependencies must be at least 48 hours old** (`minimumReleaseAge` in `pnpm-workspace.yaml`). Never add `minimumReleaseAgeExclude` entries without the maintainer's OK (see CONTRIBUTING.md, "Adding or updating dependencies").
- **All user-facing text** goes in the feature's `locales/en.json`. Every interactive element gets a `data-testid`.
- **Definition of Done** (`04-quality.md` §8) before opening a PR. PR titles use Conventional Commits and list the requirement IDs covered.
- **Never run e2e tests in a feature branch.** The Playwright app suites (`pnpm test:e2e`, `pnpm test:electron`, `pnpm test:packaged`, and any single spec under `e2e/`) run only on `dev`, once a day, after that day's feature PRs have merged into it. That daily run is the full check chain, e2e included. When it passes, `dev` merges into `main`; each failure it finds comes back as a fix task. In a feature branch, write or update the e2e specs your change needs, but don't run them, and say in the PR that e2e was left for the dev run.
- **Before opening a PR, review your diff with the `designing-solid-dry` and `reviewing-for-security` skills** (`.claude/skills/`). Fix what they flag, or say in the PR why it doesn't apply.

## Commands

| Command                                                                                                       | What it does                                                                  |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `pnpm install`                                                                                                  | Install dependencies (Superset runs this when it creates a workspace)         |
| `pnpm dev`                                                                                                      | Run the desktop app; its data goes to `<worktree>/.suite-dev`             |
| `pnpm dev:web`                                                                                                   | Run the UI in a browser against the mock core (`?scenario=`)                  |
| `pnpm build`                                                                                                    | Build the app with electron-vite into `apps/desktop/out`                      |
| `pnpm package`                                                                                                   | Build an unsigned installer for this OS into `apps/desktop/dist`              |
| `pnpm lint` / `pnpm format` / `pnpm typecheck`                                                                   | ESLint (including the `suite/boundaries` rule and the security rules), the brand check and the jscpd duplication gate (`scripts/duplication.mjs`) / Prettier / type checking |
| `pnpm lint:fix` | `pnpm lint`, applying ESLint's fixes first (deep relative imports become `#<pkg>/` imports) |
| `pnpm brand:rename`                                                                                              | After changing `packages/brand/brand.json`, rewrite the reader-facing files to the new names (`--dry-run`, `--from <old brand.json>`) |
| `pnpm test`                                                                                                      | Unit tests for every package                                                  |
| `pnpm test:integration` | Driver conformance, SSH and core integration tests against the Docker test environment (run `pnpm test:env:up` first) |
| `pnpm test:contract`                                                                                             | RPC contract tests (`test/contract/`) against the mock and the core           |
| `pnpm test:egress`                                                                                               | The contract suite with every TCP destination recorded: fails on a host the egress ledger doesn't list (`test/egress/`) |
| `pnpm test:electron` / `pnpm test:packaged`                                                                     | Launch the built / packaged app and check that the renderer reaches the core  |
| `pnpm test:env:up` / `pnpm test:env:check` / `pnpm test:env:status` / `pnpm test:env:down`                      | The shared Docker databases and SSH bastions (see `test/env/README.md`)       |
| `pnpm test:env:swap-host-key`                                                                                    | Rotate a bastion's SSH host key, to exercise host-key-change handling         |
| `pnpm test:vm:up` / `pnpm test:vm` / `pnpm test:vm:status` / `pnpm test:vm:down`                                | The provisioning VMs (Multipass, Ubuntu 24.04 and 26.04) and their tests; only on a machine with Multipass, never in `pnpm test` (see `test/vm/README.md`) |
| `pnpm licenses:check`                                                                                            | Fail on production dependencies outside the licence policy                    |
| `pnpm deps:audit`                                                                                                | Fail on a high or critical advisory in a production dependency (needs the network, so not part of `pnpm lint`) |

Commands whose tools arrive in later work packages (`test:web`, `test:e2e`, `ui:*`) print `not implemented yet (WP x.y)`.

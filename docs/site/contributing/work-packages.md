# Work packages

{brand} is built in **work packages**. A work package is one piece of work with a clear goal, a list of files it owns, the work packages it depends on and acceptance criteria. One work package is one branch and one pull request. Several run at the same time, often by coding agents, each in its own git worktree.

## Why it works this way

- **Contracts first.** The interfaces between packages (the RPC API, the driver API, the settings schema) were agreed before anything was built. Interface work runs against the mock core while the core and drivers are built against real databases.
- **Every file has one owner.** Two work packages never edit the same file. Registries fill themselves from files on disk, so nobody edits a shared list.
- **Checkpoints.** After each wave of work packages, a short pass joins everything up and fixes the glue.

## Doing one

1. Read the work package's file and the parts of the specification it points to.
2. Branch from the latest `main`: `wp/<id>-<slug>`, for example `wp/1.1-driver-postgres`.
3. Change only the paths the work package **owns** or **may touch**. If you need something else changed, stop and say what and why.
4. Don't change `packages/contracts`, `packages/rpc` or `packages/driver-api` in a feature branch. A contract change is its own pull request and merges first.
5. Write the tests first, then the code.
6. Check the Definition of Done below, then open the pull request.

## Definition of Done

1. Every acceptance criterion is met and covered by an automated test. Where that isn't possible, the pull request describes the manual check.
2. `pnpm lint`, `pnpm typecheck` and `pnpm test` pass.
3. Changes stay inside the work package's paths.
4. No contract changes.
5. Where the work package implements part of the core's API, the RPC contract tests pass against the core. Differences from the mock core are fixed in the mock or listed in the pull request.
6. For interface work: light and dark screenshots are attached, a keyboard-only walkthrough is done, interactive elements have `data-testid`s, and all text is in locale files with the product written `{!brand}`.
7. The package or feature README describes its public API, the commands it registers and how to run it.
8. Performance-sensitive code comes with a benchmark or a note on its complexity.
9. No `TODO` without a linked issue.
10. The pull request lists the requirement ids it covers.

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages and pull request titles, for example `feat(grid): column pinning` or `fix(driver-mysql): honour NO_BACKSLASH_ESCAPES`.
- The pull request template has the Definition of Done as a checklist.
- Code that handles secrets, SSH, the safety gate, the preload script, main-process IPC or child processes needs the maintainer's review. `CODEOWNERS` marks those paths.
- Pull requests are squash-merged.

## Not working on a work package?

That's fine. Bug fixes, docs and small improvements are welcome as ordinary pull requests. Open an issue first for anything large, so we can agree on the approach.

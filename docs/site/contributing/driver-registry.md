# Maintaining the driver registry

The driver registry is a list of community drivers, kept in a public GitHub repository and signed with Ed25519 keys whose public halves are built into {brand}. Until the steps below are done, **Settings → Drivers** says the registry isn't set up yet; installing a driver from a `.suitedriver` file works meanwhile. Only the maintainer can do these steps.

## Setting it up

1. **Create the repository** `robfrancken/suite-driver-registry`, public, with a `submissions/` folder and the review checklist below in its README.
2. **Make two keys.** Run `pnpm plugins:registry keygen <folder>` twice. Each asks for a passphrase of at least 20 characters, read from the terminal only, never from an argument or the environment. Keep the `active` key offline with one backup, and the `next` key cold somewhere else.
3. **Land the public keys.** Add both public keys and their key ids, with the statuses `active` and `next`, to `packages/core/src/plugins/registry/keys.json` in a pull request.
4. **Sign the first list.** Write `index.json`, check it with `pnpm plugins:registry check index.json` (the core's own schema and the trust prompt's limits), sign it with `pnpm plugins:registry sign index.json --key <active key>`, verify it with `pnpm plugins:registry verify registry.json`, and commit `registry.json`.

## Keeping it up

- **Re-sign at least every 90 days.** A list past its `expiresAt` is refused, so sign a fresh one (a higher `sequence`, a new `expiresAt`) before then, even when nothing changed.
- **Review submissions** against the checklist: the publisher's GitHub account and repository, the licence, each artifact's SHA-256 and size, the manifest's SHA-256 and claims, and the conformance summary, which you rerun with `pnpm driver:conformance <folder> --summary <file>` on at least one platform. A summary your run contradicts is refused; honest failures are listed as they are.
- **Rotate keys** by moving `next` to `active` and the old key to `retired` in the next release; a retired key still verifies the cached list and keeps its installs trusted. Mark a key `revoked` only when it is compromised: every install recorded under it becomes untrusted.
- **Revoke a driver version** by listing it under `revoked` with a reason; each computer stops it when it next fetches the list.

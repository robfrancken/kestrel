# Driver registry format 1

The driver registry is a signed list of community external drivers (`docs/protocols/external-driver.md`). {brand} fetches it only while the user has Drivers open (Settings → Drivers), verifies it against keys built into {brand}, and installs a listed driver only after the user approves it in main's trust prompt. A driver can also be installed from a `.suitedriver` file, with the same checks.

This document is normative. MUST, MUST NOT, SHOULD and MAY are as in RFC 2119. The schemas in `@suite/contracts` (`plugins.ts`) and the core's `RegistryIndexSchema` (`packages/core/src/plugins/registry/schema.ts`) are the machine-readable form of this document; where they disagree, file an issue.

## 1. Overview

- The **registry** is a public GitHub repository, by default `robfrancken/suite-driver-registry`, branch `main`.
- The **list** (`index.json`, §3) names each driver, its versions, one archive per platform with its size and SHA-256, and what each version claims.
- The registry serves one file, **`registry.json`** (§4), which carries the list's exact text and its Ed25519 signature together.
- The **core** fetches `registry.json`, verifies it, caches the last good one, and installs from it. Main asks the user. The renderer never names a URL, host or checksum.
- An installed driver runs only with an **install record** (§9.4). A folder copied into `<dataDir>/drivers` by hand never runs.

## 2. The registry repository

| Path                    | What it is                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `registry.json`         | the one file served, from `https://raw.githubusercontent.com/robfrancken/suite-driver-registry/main/registry.json` (`DEFAULT_REGISTRY_URL`) |
| `submissions/<id>.json` | one file per driver, changed by pull request                                                                                                |
| `index.json`            | the maintainer's working file, built from the submissions; not served                                                                       |

The maintainer builds `index.json`, checks it (`pnpm plugins:registry check`), signs it offline into `registry.json` (`pnpm plugins:registry sign`) and commits both.

The setting `plugins.registryUrl` (`''` means the default) MAY name a mirror. A mirror MUST serve the same signed bytes: the core trusts only its built-in keys. The setting is `''`, an `https:` URL, or an `http:` URL to a loopback host. It is never synced or exported (`NON_PORTABLE_SETTINGS`).

### 2.1 Who can publish

Anyone, by a pull request that adds or changes `submissions/<id>.json`. The repository's README holds the review checklist, and a submission MUST meet every item:

- The driver's repository is public on GitHub, and owned by the publisher or an organisation the publisher maintains. The first submission fixes the publisher's GitHub account id.
- Its licence is OSI-approved (the allowlist of `scripts/licenses.mjs`).
- Each archive is a release asset of that repository, built by its CI from a tag.
- The archive's manifest SHA-256 and claims match the submission.
- The conformance summary (§11) comes from `pnpm driver:conformance <folder> --summary <file>` against that build. The reviewer reruns it for at least one platform.
- A changed publisher or new claims are called out in the pull request: they make every user's trust prompt show again (§10.1).
- `pnpm plugins:registry check` passes. It runs the core's own schema and cross-checks, and refuses a listing whose trust prompt would pass `askOnce`'s limits (40 lines, 2,048 characters).

The maintainer re-signs the list at least every 90 days, well inside its 180-day expiry.

## 3. The list (`format: 1`)

```json
{
  "format": 1,
  "sequence": 42,
  "generatedAt": "2026-11-01T00:00:00Z",
  "expiresAt": "2027-02-28T00:00:00Z",
  "minAppVersion": null,
  "plugins": [
    {
      "id": "csv-files",
      "kind": "driver",
      "name": "CSV files",
      "description": "…",
      "publisher": { "github": "octocat", "githubId": 583231, "name": "The Octocat" },
      "license": "MIT",
      "repository": "https://github.com/octocat/suite-driver-csv",
      "versions": [
        {
          "version": "0.2.0",
          "protocol": "1.0",
          "publishedAt": "2026-10-30T00:00:00Z",
          "minAppVersion": null,
          "manifestSha256": "<64 hex>",
          "claims": {
            "engines": [{ "engine": "csv", "displayName": "CSV files" }],
            "urlSchemes": [],
            "fileExtensions": ["csv"],
            "features": []
          },
          "artifacts": [
            {
              "platform": "darwin-arm64",
              "url": "https://github.com/octocat/suite-driver-csv/releases/download/v0.2.0/csv-files-0.2.0-darwin-arm64.suitedriver",
              "sha256": "<64 hex>",
              "size": 1234567
            }
          ],
          "conformance": null
        }
      ]
    }
  ],
  "revoked": [
    { "id": "csv-files", "versions": ["0.1.0"], "reason": "Leaked passwords to stderr.", "revokedAt": "…" }
  ]
}
```

Each rule is a schema check or a cross-check after parsing. A list that breaks one is `invalid`.

| Field                        | Rule                                                                                                                                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`                     | `1`                                                                                                                                                                                                                                                                     |
| `sequence`                   | an integer from 1 to 2^31 (2,147,483,648, `MAX_SEQUENCE`)                                                                                                                                                                                                               |
| `generatedAt`                | at most 24 h after the core's clock                                                                                                                                                                                                                                     |
| `expiresAt`                  | after `generatedAt`, and at most 180 days after it                                                                                                                                                                                                                      |
| `minAppVersion`              | null or semver. Above the app's version: `appTooOld`                                                                                                                                                                                                                    |
| `plugins`                    | at most 1,000; ids unique and valid for `ExternalIdSchema`; `kind: 'driver'`                                                                                                                                                                                            |
| `name`                       | 1–64 characters                                                                                                                                                                                                                                                         |
| `description`                | at most 500 characters                                                                                                                                                                                                                                                  |
| `license`                    | an SPDX expression, at most 64 characters                                                                                                                                                                                                                               |
| `repository`                 | exactly `https://github.com/<owner>/<repo>`: `^https://github\.com/[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$`                                                                                                                                                           |
| `publisher`                  | `github` a GitHub login, `githubId` a positive integer, `name` 1–64 characters                                                                                                                                                                                          |
| `versions`                   | 1–50 per plugin, unique semver of at most 64 characters                                                                                                                                                                                                                 |
| `versions[].protocol`        | `^\d+\.\d+$`, at most 16 characters                                                                                                                                                                                                                                     |
| `versions[].manifestSha256`  | 64 lower-case hex digits                                                                                                                                                                                                                                                |
| `versions[].claims`          | 1–8 engines (`ExternalIdSchema`, `displayName` at most 64), at most 32 URL schemes and 64 file extensions (the manifest's patterns), `features` within `EXTERNAL_DRIVER_FEATURES`; each list sorted and unique                                                          |
| `versions[].artifacts`       | 1–6, at most one per platform (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`); `size` 1 byte to 256 MiB; `sha256` 64 lower-case hex digits                                                                                       |
| `versions[].artifacts[].url` | at most 512 characters, exactly `https://github.com/<owner>/<repo>/releases/download/<tag>/<file>.suitedriver`, where `<owner>/<repo>` is the plugin's own `repository` (compared without case), and `<tag>` and `<file>` match `^[A-Za-z0-9._+-]{1,128}$` with no `..` |
| `versions[].conformance`     | null or a conformance summary (§11)                                                                                                                                                                                                                                     |
| `revoked`                    | at most 1,000 of `{ id, versions: '*' or at most 50 strings, reason (1–200 characters), revokedAt }`                                                                                                                                                                    |

## 4. Signing

### 4.1 `registry.json`

```json
{
  "format": 1,
  "keyId": "0123456789abcdef",
  "signature": "<base64 of 64 bytes>",
  "index": "<the exact text of index.json>"
}
```

- The list and its signature travel in one file: `raw.githubusercontent.com` caches files independently, so a detached signature could arrive older than the list it signs.
- The outer file is at most 4 MiB + 1 KiB (`MAX_REGISTRY_BYTES`), counted while it is read. Its schema is strict: `format` is `1`, `keyId` 16 lower-case hex digits, `signature` base64 of exactly 64 bytes, `index` a string of at most 4 MiB (`MAX_INDEX_BYTES`), and no other field.
- The signed message is the prefix `suite-driver-registry/index/v1\n` followed by the UTF-8 bytes of the `index` string. The prefix keeps a registry key from being usable for anything else.
- The algorithm is Ed25519. The core verifies with `crypto.verify(null, message, publicKey, signature)`, the public key built from its 32 raw bytes as SPKI DER (`302a300506032b6570032100` followed by the key).
- `keyId` is the first 16 hex digits of the SHA-256 of the raw 32-byte public key.
- The `index` text MUST NOT be parsed before its signature verifies.

### 4.2 Verifying a fetched file

In order, each refusal with its `REGISTRY_PROBLEMS` reason:

1. No built-in key at all: `notSetUp`, and no request is made.
2. The body passes 4 MiB + 1 KiB while it is read: `tooLarge`.
3. The outer file isn't JSON or breaks its schema: `invalid`.
4. `keyId` names a `retired` key: `keyRetired`; a `revoked` key: `keyRevoked`; no built-in key: `unknownKey`.
5. The signature doesn't verify over the prefix and the `index` text: `signatureInvalid`.
6. The `index` text isn't JSON or breaks a rule of §3: `invalid`.
7. Freshness against the high-water mark (§6.2): `rolledBack`, `invalid` (`generatedAt` too far ahead), `expired`, `appTooOld`.

A fetch that fails, or answers anything but status 200, is `network`. A refused file MUST NOT replace the cache.

## 5. Keys

### 5.1 The built-in keys

The core's keys are `packages/core/src/plugins/registry/keys.json`: `[{ "keyId", "publicKey": "<base64 of 32 bytes>", "status", "note" }]`. A test checks that each `keyId` matches its key.

| Status    | Meaning                         | A newly fetched list | The cached list | Installs recorded under it |
| --------- | ------------------------------- | -------------------- | --------------- | -------------------------- |
| `active`  | the key that signs              | verifies             | verifies        | trusted                    |
| `next`    | the successor, kept cold        | verifies             | verifies        | trusted                    |
| `retired` | rotated out in the ordinary way | `keyRetired`         | verifies        | stay trusted               |
| `revoked` | compromised                     | `keyRevoked`         | dropped (§6.3)  | `untrusted`                |

A `keyId` not in `keys.json` is treated like `revoked`: it verifies nothing, its cached row is dropped, and its installs are `untrusted`. Until the maintainer adds keys, `keys.json` is `[]` and the problem is `notSetUp`.

### 5.2 Making and keeping keys

- `pnpm plugins:registry keygen <folder>` makes an Ed25519 key pair. The private key is written as encrypted PKCS#8 PEM (AES-256-CBC). The passphrase is read from the terminal, never from an argument or the environment, and MUST be at least 20 characters, since PKCS#8's default PBKDF2 is weak against a short one. The public key and `keyId` are printed for `keys.json`.
- The maintainer makes the `active` and `next` keys at the same time. The `active` key lives offline, encrypted, on the maintainer's machine and one backup. The `next` key is kept cold elsewhere, so a rotation needs no app release first.
- `pnpm plugins:registry sign <index.json> --key <pem>` writes `registry.json` beside the input, carrying its exact text. `verify <registry.json>` checks a file against `keys.json`. Neither prints the passphrase.

### 5.3 Rotation

1. The registry signs with `next` from some day on.
2. The following app release marks the old key `retired`, makes `next` the `active` key, and adds a new `next`.

Users on older releases keep working, since they already trust `next`. Nobody's installs change: a `retired` key still vouches for what it signed.

### 5.4 Revoking a key

For a compromise, an app release marks the key `revoked`, and the registry signs with `next` at once. On that release:

- a list signed by the key is `keyRevoked`;
- the cached row it signed is dropped with its high-water mark (§6.3);
- installs recorded under it become `unavailable: untrusted` ("The key that vouched for this driver was withdrawn. Install it again from Drivers."). Installing again from a list signed by a live key fixes it.

{brand} can't learn of a compromise without an update: the registry is its only network call, and a stolen key signs whatever it likes. Until the revoking release, updates are still never automatic, a changed publisher or claims still shows the trust prompt, and a downgrade isn't an install.

## 6. Fetching, freshness and the cache

### 6.1 When the core fetches

- Only `plugins.index` fetches, and only with `refresh: 'stale'` (when the cache is missing or older than 10 minutes) or `refresh: 'always'`. `'never'` reads the cache only.
- Only the Drivers page calls `plugins.index`: `'stale'` when it opens, `'always'` for Check now.
- One request per fetch, 30 s in all, for `registry.json` only, through the network gate (§13). It MUST follow no redirect: any 3xx is `network`.

### 6.2 Freshness and the high-water mark

The cached row's `sequence` is the **high-water mark**. A newly fetched list:

- with a `sequence` below the mark is `rolledBack`;
- with the same `sequence` and a different `index` text is `rolledBack`;
- with `generatedAt` more than 24 h after now is `invalid`;
- whose `expiresAt` has passed is `expired`;
- whose `minAppVersion` is above the app's is `appTooOld`.

The mark ignores the URL a list came from. Switching `plugins.registryUrl` to a mirror compares the mirror's list against the same mark, so a mirror can't replay an older list. `sequence` is capped at 2^31, so no list can push the mark out of reach.

### 6.3 The cache

The core keeps one row: the URL, `registry.json`'s bytes, the `keyId` that signed it, `sequence` and the fetch time.

- The row is verified again whenever it is read. A `retired` key still verifies it.
- When its `keyId` is now `revoked`, or unknown to this release, the row is deleted, mark and all, before anything else. Otherwise a stolen key could sign a list with a huge `sequence` and freeze every later honest list out as `rolledBack`.
- When a fetch is refused, `plugins.index` answers with the cached list (`state: 'cached'`) and the refusal as `problem`. With no cache it answers `state: 'none'`.
- Its revocations apply even after it expires. An expired cache still lists drivers, marked so, but offers no installs or updates.

## 7. Revoking a driver

The list's `revoked` entries revoke a driver's versions (`versions: '*'` for every version). The registry's maintainers add one for a malicious or dangerously broken release.

- As soon as a list carrying the revocation is verified, or at start from the cache, the installed version is listed `unavailable: revoked` with the reason, and its host stops. Its open sessions fail with `CONNECTION_LOST`, and new connections fail with the reason.
- Drivers offers Uninstall, and Update or Roll back when a version that isn't revoked is there. There is no override.
- A revoked version can't be installed, from the registry or from a file (`revoked`).
- A driver installed from a file is touched only by a revocation of its id and version.

## 8. The archive (`.suitedriver`)

- A **zip** whose root holds `suite-driver.json` and the files its manifest names, laid out as the `<dataDir>/drivers/<id>/<version>/` folder, with no top folder. No other archive format is accepted.
- Only files and folders; each stored or deflated.
- At most 256 MiB packed, 1 GiB unpacked and 1,000 entries (`ARCHIVE_LIMITS`).
- One archive per platform. Its manifest MAY list every platform's binary, but only this platform's binary MUST be in it.
- `pnpm driver:pack <folder> [--out <file>]` writes one, reproducibly, and refuses a link, a device or a path that leaves the folder.

## 9. Installing

### 9.1 From the registry (`plugins.install`)

1. **Check**, with the cached, unexpired list: the version exists and isn't revoked; it has an artifact for this platform; its `protocol` is compatible; its `minAppVersion` is met; and its engines don't collide with a reserved id, a built-in driver or another installed driver (`engineTaken`). The version MUST be above the driver's current trusted, ready version: one at or below it is refused with INVALID_INPUT, `data.reason: 'notNewer'`, before the prompt. Going back is only through Roll back. One operation per driver id at a time (`busy`); at most two installs at once.
2. **Trust** (§10), before any byte is downloaded. A decline rejects with PROMPT_CANCELLED.
3. **Download** into `<dataDir>/plugins/partial/`, with the list's size (`sizeMismatch`) and SHA-256 (`checksumMismatch`).
4. **Unpack** into a private folder under `partial/`. Refused (`unsafeArchive`): absolute names, `..`, backslashes, `:`, links, devices, FIFOs and sockets, duplicate names, two names equal after case folding (NFC, then lower case), sizes that disagree with the entry header, and anything past §8's caps.
5. **Verify:** `suite-driver.json` is a regular file of at most 1 MiB whose SHA-256 equals the list's `manifestSha256` (`manifestMismatch`) and which parses as a manifest; its `id` and `version` are the ones asked for, and its claims equal the list's; this platform's binary resolves inside the folder, is a regular file and not a link, and its SHA-256 equals the manifest's (`binaryMismatch`). It is then made executable by the user only.
6. **Place:** rename the folder to `<dataDir>/drivers/<id>/<version>`, then run the external driver protocol's ownership and permission checks on it. A folder already at that version is replaced only when that version is `untrusted` or has no record. A trusted version's folder is never replaced.
7. **Record:** the install record names the driver, version, manifest and archive SHA-256, `source: 'registry'`, the `keyId` that signed the list, the publisher and the claims.
8. **Switch:** the drivers reload. For an update the old version's host stops and its sessions reconnect to the new version. Versions older than the previous one are removed with their records.

Any failure or cancel removes the partial files and leaves the drivers folder and records as they were. A full disk is `diskFull`. Rename comes before record, so a crash between them leaves a folder with no record, which never runs.

### 9.2 From a file (`plugins.installFile`)

1. The path MUST carry a `plugin` grant from main's open dialog (an hour), and the file is at most 256 MiB.
2. The core copies it into `partial/`, hashing as it goes, so later changes to the original can't matter.
3. Unpack and verify as §9.1 steps 4–5, without the list's pins: the manifest's own id and version, and this platform's binary against the manifest.
4. **Provenance:** when the cached, verified list has an artifact for this platform with this SHA-256, and that version's `manifestSha256` matches, the install counts as the registry's (`source: 'registry'`, its publisher and key). Otherwise `source: 'file'` and the publisher is unknown.
5. Revoked, `engineTaken`, or `notNewer` (as from the registry) is refused.
6. Trust (§10), then place, record and switch as §9.1 steps 6–8.

### 9.3 Updates, rollback and uninstall

- An update is an install of a newer version from the cached, unexpired list (§9.1).
- Update keeps the previous version for one rollback. `plugins.rollback` needs a previous version folder with a record, not revoked; with none it is refused with INVALID_INPUT, `data.reason: 'noPrevious'`. The UI always confirms a rollback first.
- Uninstall stops the driver's host before removing its folder and records. The trust approval stays (§10.1).

### 9.4 Trust

A driver version runs only when `trustOf` says so:

| Condition                                                                               | Verdict                               |
| --------------------------------------------------------------------------------------- | ------------------------------------- |
| no install record with that id, version and manifest SHA-256                            | `untrusted` (copied in by hand)       |
| the version is revoked                                                                  | `revoked`, with the registry's reason |
| `source: 'registry'` and its `keyId` isn't a built-in `active`, `next` or `retired` key | `untrusted` (the key was withdrawn)   |
| otherwise                                                                               | trusted                               |

Of the versions that parse and are compatible, the highest trusted one runs. The record stops hand-copied and leftover folders; a process running as the user can write it too, and a same-user attacker is out of scope.

### 9.5 Install problems

`plugins.progress` ends a failed install with one of `PLUGIN_INSTALL_PROBLEMS`: `network`, `sizeMismatch`, `checksumMismatch`, `unsafeArchive`, `diskFull`, `manifestMismatch`, `binaryMismatch`, `notForThisPlatform`, `incompatible`, `engineTaken`, `revoked`, `busy`. Its `detail` is written by the core in fixed words, never a path. `data.reason` of an INVALID_INPUT from `plugins.*` is one of `PLUGIN_REASONS`: `notChosen` (`installFile` of a path the user didn't pick in the open dialog, grant `plugin`), `notNewer`, `noPrevious`.

## 10. The trust prompt

### 10.1 When it shows

The core asks main (`main.confirmPlugin`) through `askOnce`, keyed by `sha256(JSON.stringify(['plugin', id, publisherKey, claims]))`. `publisherKey` is `gh:<githubId>` for a registry install and `file:<archiveSha256>` for a file; `claims` is canonical (sorted lists). So it shows:

- before the first install of each driver;
- again when the publisher changes, the claims change in any way, or the source changes between the registry and a file;
- every time for a different file;
- never twice for the same key once approved.

A decline is remembered for the core's session, so a renderer can't show the dialog over and over. Without main (tests, the web build) nothing is approved, so nothing installs. Uninstall keeps the approval.

### 10.2 What it shows

Main's own native box: type `warning`, Cancel the default. Every value from the list or a manifest is quoted so control and bidi characters can't disguise it.

- **Title:** "Install this driver?"; for an update, "Trust this driver's update?"; for a file whose publisher is unknown (`source: 'file'`), "Install a driver from an unknown publisher?".
- **Message:** "{name} {version} runs on this computer as you."
- **Detail:** that installing means trusting it with the user's account (it can read {brand}'s data folder, including saved connections, and open its own network connections; on Windows and Linux, decrypt every password {brand} has saved); that {brand} checks its files, not what it does; then the publisher (or "unknown" for a file), repository, licence, engines, the links and files it opens, its server reads, its conformance (§11), the archive's SHA-256, and, when it asks again, what changed since the user trusted it.
- **Buttons:** "Install" (or "Update") and "Cancel".

## 11. The conformance summary

`pnpm driver:conformance <folder> --summary <file>` writes, failures included:

```json
{
  "format": 1,
  "suite": "2.48.0",
  "ranAt": "…",
  "platform": "linux-x64",
  "driver": { "id": "csv-files", "version": "0.2.0", "manifestSha256": "…" },
  "engines": {
    "csv": {
      "passed": ["connect", "errors"],
      "skipped": [{ "group": "transactions", "reason": "CSV files have no transactions" }],
      "failed": [{ "group": "cancel", "test": "cancels within 2 s" }]
    }
  }
}
```

- `suite` is the runner's contract version. At most 64 groups per engine; group names, test names and reasons at most 200 characters each.
- The list carries `suite`, `ranAt`, `platform` and `engines` per version. `driver` stays with the submission, and reviewers check it against it.
- Drivers shows "Conformance passed" (none failed), "Fails {n} checks" with the groups, or "Not checked" (null).
- A failing driver can still be installed; the trust prompt names the failed groups. Registry policy accepts honest failures and rejects a summary the reviewer's run contradicts.

## 12. Offline

- Installed drivers need no network: discovery, the trust check and the revocations read local files and the store.
- The cached list stays browsable offline; a fetch that fails is `network` and the cache is served (§6.3).
- "Install from file…" installs a `.suitedriver` with the same checks (§9.2). A file a registry release published counts as the registry's when the cached list names its SHA-256.

## 13. Network

Every request goes through {brand}'s network gate, and the Network page lists each one.

| Traffic                           | Rule                                                                                                                                                                                                                             | Fetch options                               | Ledger |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------ |
| The signed list (`registry.json`) | one-off, for the list's host and port, 2 minutes at most, revoked after the fetch; `{ applet: 'database', reason: 'plugin registry', source: { kind: 'registry', id: <host> } }`                                                 | `{ redirect: 'error', ownRulesOnly: true }` | yes    |
| An archive                        | one-off per install, for `github.com` and `release-assets.githubusercontent.com` on port 443 (`RELEASE_HOSTS`), revoked at the end; `{ applet: 'database', reason: 'plugin', source: { kind: 'download', jobId: <installId> } }` | `{ ownRulesOnly: true }`                    | yes    |

- With `ownRulesOnly`, only that fetch's own rules admit it: not another owner's live rule, and not loopback. GitHub's one redirect, from `github.com` to `release-assets.githubusercontent.com`, stays between the install's own hosts; a redirect anywhere else is refused.
- The request carries nothing about the user.
- **Test-only overrides** (`startCore` options, never settings): a test registry key and artifact origin. Main passes them from `SUITE_TEST_REGISTRY_KEY` and `SUITE_TEST_ARTIFACT_ORIGIN` only when `isTestBuild() && !app.isPackaged`. A packaged app ignores both, and a record under a key that isn't built in is `untrusted`.

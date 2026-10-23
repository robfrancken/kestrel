# Local sites (`sites`) Phase 3: the full local stack — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Write each task's tests first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** plan only. No code until the coordinator approves it. Several items change the user's system (a resolver, the hosts file, a local CA, low ports); each is a question in §7 with a recommended default, and each has an Undo.

**Goal:** SITES-15 to SITES-18, SITES-21 and SITES-22 (design §2, §7.3, §8, §13's Phase 3 table: 13.15 to 13.18, 13.21, 13.22). With them, `sites` covers the whole local stack without the user installing PHP, Node or a web server:
- managed PHP and Node builds, downloaded on request, pinned and verified;
- opt-in `.test` names, a local CA and HTTPS, and ports 80 and 443, each with a preview, one OS prompt and an Undo;
- native MySQL, MariaDB, Postgres, Redis and Mailpit where an upstream build exists, so a laptop without Docker gets services;
- sharing a site on the LAN (with a QR code) or through a Cloudflare quick tunnel, ngrok or Expose: never by default, always with an expiry and a visible indicator;
- `.env` key and runtime parity with the environment's server;
- a simple mode for non-developers, idle-suspend, and adopting worktrees made elsewhere.

13.19 (database clone and seed snapshots) and 13.20 (the request inspector) are out of this plan; §3.7 says what they need.

**Architecture:**
- **Contract:** one additive PR first, 2.32.0 (the next free minor: `dev` is at 2.30.0 and deploy Phase 3 claims 2.31.0). It carries the mock and the contract cases, as Phase 2's PR 1 did.
- **Managed runtimes** are shared core (`packages/core/src/runtimes/managed/`), so `code` gets managed PHP too. A pinned manifest ships inside the signed app and is the trust root: every download is checked against its size and SHA-256 before anything is extracted or run.
- **HTTPS is terminated by the Phase 2 router** (a TLS listener beside its HTTP one, on the same worker), with leaf certificates the core issues from a name-constrained local CA. No Caddy (Q1).
- **System changes** run through one small engine: plan, preview hash, `requireApproval` (`provision`), then exactly one OS prompt (osascript, pkexec or UAC), then a read-back check and a record that Undo replays in reverse.
- **Sharing** reuses the router's proxy core: a share listener (LAN address or loopback for a tunnel) that forwards to one site and checks a share key.
- **Parity** reads names only. The server side is deploy's `.env` key reader, moved to shared core, plus a registry through which `deploy` says where an environment's `.env` lives.

**Tech stack:**
- TypeScript, zod 4, Vue 3 with the `Common*` wrappers, Vitest.
- `node:crypto` (keys, signatures, hashes, a small DER writer for X.509), `node:dgram`, `node:tls`, `node:http` and `node:net` inside `packages/egress` only.
- New dependencies, each at least 48 h old, permissive, pinned to the version the lockfile already has where it has one: `tar` 7.5.22 (ISC, published 2026-07-24, already in the lockfile) in `@suite/core`; `uqr` 0.1.3 (MIT, no dependencies, last published 2026-04-03) in `@suite/app` for the QR code. Neither has an install script, so `allowBuilds` gains nothing. `yauzl` is already a core dependency.
- Upstream binaries (§3.1.2), downloaded at the user's request, never bundled.

**Spec and inputs:**
- `docs/superpowers/specs/2026-10-20-sites-applet-design.md`, all of it, especially §1.4, §2, §4.2–§4.9, §6, §7.3, §8, §11, §13 and §14;
- `.superpowers/plans/2026-10-23-sites-phase-2.md` (the router, services, the recipe approval);
- every review section of `briefs/sites-phase2-plan.md`. Their rules hold here, and §4.2 maps the ones that bite Phase 3;
- `.superpowers/plans/2026-10-23-deploy-phase-2.md` §3.6 (deploy's `.env` keys) for 13.21.

## Global constraints

- **Writing names:** never the product name or an applet's display name. Code uses `@suite/brand` (`brand.name`, `brand.executableName`); text writes `{brand}` and `{applet.sites}`. Below, `<exe>` stands for `brand.executableName` in a path or marker. Every user-facing string goes in `features/manager/locales/en.json`.
- **UI:** `Common*` wrappers only, a `data-testid` on every interactive element, Phase 1 and 2 test ids unchanged.
- **Contracts are frozen** in feature branches. Everything in §5 lands in PR 1 first.
- **Commands are argv arrays.** The only shell text {brand} ever builds is the elevated script of §3.2.1: a fixed template per OS, every value checked against a pattern and then quoted by one tested function, file contents passed as base64.
- **What {brand} never does, still:** write the user's own `.env` (the one exception stays `.env.example` → `.env` on the user's press, plus Q15's `key:generate` on that new file); take ports 80 or 443 by default; change DNS, the hosts file, certificate trust or sysctl without the preview, the OS prompt and a recorded Undo; install a container runtime; start a share by itself or keep one past its expiry, its site or {brand}.
- **Downloads:** only manifest entries; size and SHA-256 checked before extraction; nothing from a download runs before its probe; every host through the egress gate with a one-off rule that expires.
- **Listeners:** loopback only, except a LAN share, which binds one private address the user picked, for the share's lifetime.
- **Secrets:** tunnel tokens are write-only from the renderer and decrypted only in the core, passed to a tool through its environment, never argv. The CA's root key is never written anywhere; the intermediate key is stored encrypted through the SecretBroker. Parity carries key names only, never values or hashes of values.
- **Checks and e2e:** workers run only the test files they write or change, and lint only their changed files. e2e specs are written, never run, in a feature branch. Tests that need the network use a loopback fixture server, never a real host.
- **Each PR before it opens:** the `designing-solid-dry` and `reviewing-for-security` skills on the diff, §4.1's rows answered with file:line, and a Conventional Commits title listing the requirement ids.

## Review focus

The seven inputs most likely to bite a user that no task's happy path exercises. Each has a test in the PR that owns it.

1. **A hostile or broken download:** wrong bytes, a truncated body, a body longer than the manifest's size, a redirect to a host the manifest doesn't name, an archive entry `../../.zshrc`, an absolute path, a symlink to `~/.ssh`, a hard link, a device file, a setuid bit, or a zip bomb. Nothing is installed, the partial files are gone, and the row says why. Owner: PR 2, `managed-install.test.ts` and `extract.test.ts`.
2. **A hosts file the user edited around the {brand} block:** CRLF line endings on Windows, no trailing newline, a duplicated marker, a block edited by hand, or a change between preview and apply. Apply and Undo touch only the block and keep every other byte; a file that changed since the preview is not written (compare-and-swap in the elevated script). Owner: PR 7, `hosts-block.test.ts`.
3. **The intermediate key leaks.** A certificate for `example.com` or `bank.test.evil.com` signed with it fails chain validation (name constraints on both CA certificates), and the root key cannot sign anything new because it no longer exists. Owner: PR 6, `ca.test.ts`, with PR 5's `verifyChain` helper.
4. **A share left on:** the laptop sleeps past the expiry, {brand} crashes, the site stops, or the Wi-Fi changes. The share never outlives its expiry, its site or {brand}; at the next start an orphaned tunnel process whose identity matches is killed. Owner: PR 14, `shares.test.ts`.
5. **A LAN visitor without the key,** or with a wrong key, `Host: evil.example`, an absolute-form target, `CONNECT`, or spoofed `X-Forwarded-*` headers (including underscore spellings). Each gets a refusal page, and no byte reaches the site. Owner: PR 13, `share-proxy.test.ts`.
6. **The user cancels the OS admin prompt, or Linux has no polkit agent.** The state stays `off`, nothing is half-written, the record isn't created, and the manual path (the script with Copy, then Check) is offered. Owner: PR 7, `elevate.test.ts`.
7. **A `.env` full of real secrets compared with a server.** Only key names and set/empty flags leave the two files: no value or hash appears in the result, the core log, the timeline or an error. Owner: PR 16, `parity.test.ts`.

---

## 1. C4 re-check of the design against `dev` (c39320ca, 2.30.0)

### 1.1 What `dev` has that Phase 3 builds on

| Design item | On `dev` | Where |
|---|---|---|
| `PhpRuntime.source` / `NodeRuntime.source` `'managed'` | contract only; nothing produces it | `contracts/src/applets/sites/sites.ts:68`, `:83`; the locale already words it (`features/manager/locales/en.json:72`) |
| Runtime discovery | host installs only | `core/src/runtimes/candidates.ts` (`phpRuntimeCandidates:101`, `nodeRuntimeCandidates:145`); `code` uses the shorter `phpCandidates` (`runtimes/php.ts:35`) through `findPhp` (`code/targets.ts:141`) |
| A download client | **none** | `gate.fetch` (`egress/src/fetch.ts:66`) is https-only, follows ≤ 5 redirects and checks each hop against the rules; the only body reader is `accounts/http.ts:41` (10 MiB, no file, no hash) |
| Jobs for downloads | **don't fit** | `JobKindSchema` is `export … restore` and `JobInfo.connectionId` is required (`contracts/src/transfer.ts:106`), so downloads get their own progress event |
| `EgressSource` `download { jobId }` and `tunnel { id }` | in the contract and the Network UI; no core user | `contracts/src/egress.ts:12-21`; `features/network/locales/en.json:51,53` |
| UDP | not in `EGRESS_PROTOCOLS` (`tcp`, `tls`, `https`, `ssh`); `dgram` allowed only in `packages/egress/src/` | `contracts/src/egress.ts:8`; `tools/eslint-plugin/src/rules/no-raw-network.js:10,29` |
| The router | a worker with messages `routes` and `close` in, `listening` and `error` out | `egress/src/router/client.ts:19-21`, `proxy.ts:336`; core wiring `applets/sites/router.ts`; `urlFor` skips the router URL on port 80 (`router.ts:167`) |
| Elevation | **none** anywhere | no osascript, pkexec or UAC in `apps/desktop` or `packages/core` |
| `isAllowedExternalUrl` | `https:`, `mailto:`, and `http:` to `127.0.0.1`, `[::1]` or `*.localhost` with an explicit port | `apps/desktop/src/main/dialog-options.ts:16-34` |
| Feature-owned secrets | the accounts pattern | `accounts/vault.ts:45`, table `account_secrets` (`010-accounts.sql:19`); `StoredSecret` (`store/types.ts:105`) |
| Windows user-only ACLs | **none**; files rely on the profile's inherited ACL | no `icacls` anywhere |
| Migrations | latest `018-deploy-gates.sql` | `core/src/store/migrations/` |
| Generated Compose services | pinned images, loopback ports, no credentials | `applets/sites/services/generate.ts` (`GENERATED_IMAGES`, `envLines`) |
| `git worktree list` | used for warnings and checks only | `applets/sites/branches/git.ts:103` |
| `sites.compareEnvironment`, `sites.openRequest` | catalogue entries, not provisional, registered nowhere | `contracts/src/handoffs.ts:144`, `:279-284` |
| deploy's `.env` key reader | in deploy's core, so `sites` can't import it | `applets/deploy/env.ts:64` (`readEnvKeys`), `runner/env-keys.awk`, `runner/layout.ts:51` (`deployEnvFile`) |
| A server's PHP versions | shared core | `core/src/servers/probe.ts:231` (`probeServer`) |
| `ServersService.open(serverId, origin, signal, applet)` | shared core | `core/src/servers/service.ts:42`; applets reach it through `runtimeInternals(core).servers` |
| A method can't also be a namespace | enforced (Phase 2 renamed `sites.checks.fix` to `sites.fixCheck`) | `sites.runtimes` is a method, so managed-runtime methods go under `sites.managed.*` |
| Contract version | 2.30.0; deploy Phase 3 claims 2.31.0 and §5.ah | `contracts/src/version.ts:5`; `.superpowers/plans/2026-10-24-deploy-phase-3.md:16` |

### 1.2 What the design gets wrong, or leaves open, against `dev` and the real world

1. **Caddy isn't needed.** The router already does `Host` routing, header hygiene, limits and pages, on a worker, reviewed over 100 raw-socket probes. A TLS listener beside it (Node's `tls`, SNI per host) gives HTTPS with no download, no second proxy to supervise and no Caddy admin API on `localhost:2019` to lock down. The design keeps `artisan serve` behind the proxy either way (Q1).
2. **"The download host the user picks"** (§4.8): there is no picking. Hosts come from the pinned manifest, one rule per host per install, expiring with it.
3. **Upstream checksums and signatures are uneven** (checked 2026-10-24):
   - Node publishes `SHASUMS256.txt` signed by its release keys; Windows `node.exe` is Authenticode-signed.
   - Caddy, Postgres builds and Valkey publish checksum files (Caddy's signed with cosign).
   - Static PHP builds (`dl.static-php.dev`) and Mailpit publish **no** checksums; cloudflared lists them only in release notes.
   So the trust root is the manifest in the signed app, with hashes the builder records at pin time and cross-checks against upstream files where they exist (Q3).
4. **"Signed on Windows":** {brand} can't re-sign a download on the user's machine, and most upstream Windows builds aren't Authenticode-signed. The plan verifies the pinned hash everywhere and, on Windows, the Authenticode signer where upstream signs (Q4).
5. **The CA key** (§4.9 keeps it in `certs/` at `0600`): better, the root key is generated in memory, signs the root and one intermediate, and is discarded. Only the intermediate key is kept, encrypted through the SecretBroker. Leaves live in memory. Both CA certificates carry critical name constraints.
6. **macOS trust in the System keychain needs admin.** Trust in the login keychain's user domain needs only the user's password in macOS's own dialog, and Safari, Chrome and Edge honour it (Q5).
7. **Windows hosts entries for every branch** would mean a UAC prompt on every run branch. The hosts method lists main sites only; branch sites keep their `*.localhost` names there (Q7).
8. **Native services can't be sourced everywhere.** No upstream ships Redis for macOS or Windows, MariaDB for macOS, or a generic Valkey outside Ubuntu builds. Those combinations fall back to Phase 2's Compose services (Q9). Instances are shared per user (one MySQL for every site, as the design's per-user data folders imply), not per site.
9. **MySQL's X plugin** listens on port 33060 on every interface by default. The generated config turns it off.
10. **Cloudflare quick tunnels use QUIC (UDP) by default,** which the ledger can't name. The tunnel is started with `--protocol http2`, so its edge use is TCP on port 7844, and with `--no-autoupdate`.
11. **A shared Laravel site with Vite's dev server** loads its assets from `127.0.0.1:<vite port>`, which other devices can't reach. The share dialog warns (`viteNotShared`) and suggests a build.
12. **`trustProxies`** matters for HTTPS through the router too, not only for shares: without it Laravel builds `http://` links behind TLS.
13. **The design's `site_secrets`** keys tunnel tokens per site, but a token belongs to an account. They go in `tunnel_secrets`, one row per provider.
14. **"Mailpit's web UI opens in {brand}"** would need remote content in the renderer, which the CSP forbids. It opens in the system browser on its loopback URL, and {brand} shows the unread count (Q11).
15. **"Run with Sail"** moved to Phase 3 by Phase 2's Q2 but has no WP (Q17).
16. **Method names:** `sites.runtimes` is a method, so the new ones are `sites.managed.*`.
17. **URLs `isAllowedExternalUrl` refuses:** `http://shop.test:8180`, and any port-80 router URL (`http://shop.localhost`). PR 9 widens it, security-reviewed (§3.2.6).

### 1.3 Edits the coordinator applies to the spec files

Section numbers are the sites design's unless named otherwise.

1. **§2 table, Phase 3 row:** "Managed runtimes (static PHP, Node) downloaded on request; opt-in `.test`, a local CA and HTTPS through the router, ports 80/443; native services (MySQL, MariaDB, Postgres, Redis, Mailpit) where upstream builds exist, Compose otherwise; sharing (LAN with QR, Cloudflare quick tunnels, the user's ngrok or Expose); `.env` and runtime parity with servers; simple mode, idle-suspend and adopting worktrees. Database clones (13.19) and the request inspector (13.20) wait for their service specs."
2. **§4.2 "Other contract changes":** add "Phase 3 (2.32.0): managed runtimes (`sites.managed.*`), system integration (`sites.system.*`), native services (`sites.native.*`), shares (`sites.shares.*`, `Site.share`), parity (`sites.parity`), worktree adoption (`sites.branches.worktrees`, `.adopt`), the `trustProxies` check, and four settings. All additive." Add this plan's §5 methods to the methods table with their WPs.
3. **§4.4:**
   - Replace the `site_secrets` row with `tunnel_secrets` (`provider`, `ciphertext`, `backend`, `updated_at`), one row per provider.
   - Add `sites_ca` (one row: the root and intermediate certificates, the intermediate key's ciphertext and backend, the root's SHA-256 fingerprint), `sites_system_changes`, `native_services` and `site_shares` (§3).
   - Files: replace "Phase 3 `certs/`" with "Phase 3: `<dataDir>/runtimes/<kind>/<version>/` (managed runtimes, shared with `code`) and `<dataDir>/sites/services/<id>/` (native services' data and logs). No certificate or key is written as a file."
4. **§4.7 table:** add "Install or remove a managed runtime | — | none (the UI shows size and host first) |"; "Start a native service | `execute` | allow |"; "Remove a native service's data | `destructive` | `typed` |"; "Share a site | `deploy` | confirm | never by default; an expiry is required (Q14) |".
5. **§4.8 Phase 3 rows:** "the manifest's hosts per runtime (§3.1.2 of the Phase 3 plan), one-off `https` rules with source `download`, expiring with the install"; "Cloudflare: `api.trycloudflare.com:443`, `region1.v2.argotunnel.com:7844`, `region2.v2.argotunnel.com:7844` (TCP, `--protocol http2`); ngrok and Expose: the hosts their documentation names; source `tunnel`, while the share is on". Add: "The `.test` DNS responder and share listeners are inbound, never ledgered."
6. **§4.9:** replace the CA sentence with "The local CA's root key is generated in memory and discarded after it signs the intermediate. The intermediate key is stored encrypted through the SecretBroker. Leaf keys live in memory." Replace the tunnel sentence with "`tunnel_secrets`".
7. **§6.1:** add "Managed runtimes (`<dataDir>/runtimes/`) are listed with source `managed`, after the host installs, by both `phpRuntimes` and `phpCandidates`."
8. **§7.3:** replace the table with this plan's §3.2 tables; "HTTPS: the router terminates TLS with leaf certificates the core issues (no Caddy)"; macOS trust in the login keychain (Q5); the Windows hosts block lists main sites only (Q7); the Linux low-ports change is a sysctl drop-in for port 80 (Q8).
9. **§8 Phase 3:** replace with this plan's §3.3 summary: shared instances per user, the sourcing table, the Compose fallback, passwordless loopback (Q10), Mailpit in the system browser (Q11).
10. **§11.1 last bullet:** "Phase 3 lets `http:` open `*.test` names, and loopback or `*.test` names without a port (port 80)."
11. **§13 Phase 3:** 13.15 drops Caddy; replace the table with this plan's §6 PR table. 13.19 and 13.20 wait for the snapshot/clone and capture service specs (§3.7).
12. **§14:** add D13–D16 for Q1, Q3, Q5 and Q9 once the maintainer answers.
13. **02-contracts §5:** a §5.ai note for 2.32.0, which the coordinator writes once PR 1 is open (§5.ah is deploy Phase 3's).

## 2. Builder's choices

1. **PR 1 carries the mock and the contract cases.** Each case for a core that isn't built is `mockOnly: '<WP>'`, and the core PR drops the tag. The managed-install case stays `mockOnly` for good: a core run would reach a real host. PR 2's tests cover the core with a loopback server.
2. **One manifest for everything {brand} downloads:** PHP, Node, the native services and cloudflared. Updates arrive with {brand} releases. Nothing asks upstream for "latest" at runtime.
3. **Managed runtimes are shared core,** listed after host installs. When versions tie, the host install wins: it's the user's own setup.
4. **Installing changes nothing on the system:** files under `<dataDir>` only. So it asks no approval in the core; the UI shows the size, host and licence before it calls `install`. The probe runs the binary, which is pinned content, as detected commands run without a box.
5. **The router owns every listener {brand} serves sites on:** HTTP, HTTPS and share listeners, all on its worker, all through one proxy core.
6. **A system change is a record.** Undo replays the record, never a fresh guess: it removes exactly the file it wrote (if its content is still {brand}'s), the block it added, or the certificate with the recorded fingerprint.
7. **Native services are shared instances per user,** one per kind and line (`mysql-8.4`, `postgres-18`), with their own small supervisor built from the sites supervisor's helpers (`spawn.ts`, `identity.ts`, `logs.ts`, `machine.ts`). They don't share `site_processes`, whose rows belong to sites.
8. **Shares aren't supervisor processes.** A share has its own table so that anything found at start is stopped, never re-adopted.
9. **Simple mode is UI plus one setting.** It reuses the health ladder's actions, the installer and the same approvals.

## 3. Design

### 3.1 Managed runtimes and downloads (13.15, SITES-15)

#### 3.1.1 The manifest

`packages/core/src/runtimes/managed/manifest.json`, read through `ManifestSchema` (core-only zod, `manifest.ts`). One entry per kind, version, OS and CPU:

```ts
interface ManifestEntry {
  kind: ManagedRuntimeKind; version: string; line: string;   // line: '8.4', '22', '8.4' (MySQL), '18', '1' (Mailpit)
  os: 'darwin' | 'win32' | 'linux'; arch: 'arm64' | 'x64';
  url: string;                       // https only
  hosts: string[];                   // the url's host plus every redirect host; nothing else is allowed during the install
  size: number; sha256: string;      // exact download size; lowercase hex
  archive: 'tar.gz' | 'tar.xz' | 'zip'; strip: number;       // leading folders to drop
  bin: string;                       // the main executable, relative ('bin/php', 'php.exe', 'bin/node', 'mailpit')
  unpackedMax: number;               // bytes; extraction stops past it
  licence: string;                   // SPDX id
  upstream: { checksums: string | null; signature: 'gpg' | 'cosign' | 'authenticode' | null };  // what the pin script cross-checked
  signer?: string;                   // Windows: the Authenticode subject's O= value that must match (e.g. 'OpenJS Foundation')
}
```

`scripts/runtimes-pin.mjs` (dev tool, never shipped) downloads a URL, records size and SHA-256, cross-checks the upstream checksum file when the entry names one, and prints the entry. GPG and cosign checks are a manual step the PR records (`gpg --verify`, `cosign verify-blob`).

#### 3.1.2 Sources (Q2, Q3, Q4, Q9)

| Kind | macOS | Windows | Linux | Source and host | Licence | Upstream check |
|---|---|---|---|---|---|---|
| `php` 8.2–8.5 | arm64, x64 | x64 | arm64, x64 (musl, static) | static-php-cli `common` builds, `dl.static-php.dev/static-php-cli/{common,windows/spc-max}/` | PHP-3.01 (builds by an MIT tool) | none: pin-time hash only |
| `node` 22, 24 | arm64, x64 | x64, arm64 | arm64, x64 | `nodejs.org/dist/v<v>/` | MIT | `SHASUMS256.txt` (GPG); Windows Authenticode `OpenJS Foundation` |
| `postgres` 17, 18 | arm64, x64 | x64 | x64, arm64 (glibc) | `github.com/theseus-rs/postgresql-binaries` releases (redirects to `release-assets.githubusercontent.com`) | PostgreSQL | per-asset `.sha256` and provenance |
| `mysql` 8.4 | arm64, x64 | x64 | x64, arm64 (glibc 2.28, `.tar.xz`) | `cdn.mysql.com/Downloads/MySQL-8.4/` | GPL-2.0 (the user downloads it; {brand} doesn't redistribute) | GPG `.asc` |
| `mariadb` 11.8 | — (Compose) | x64 | x64 (glibc) | `archive.mariadb.org` | GPL-2.0 | `sha256sums.txt` |
| `redis` | — (Compose) | — (Compose) | x64, arm64 (Valkey, Ubuntu 22.04/24.04 builds) | `download.valkey.io/releases/` | BSD-3-Clause | `.sha256` |
| `mailpit` 1 | arm64, x64 | x64, arm64 | x64, arm64 | `github.com/axllent/mailpit` releases | MIT | none: pin-time hash only |
| `cloudflared` | arm64, x64 | x64 | x64, arm64 | `github.com/cloudflare/cloudflared` releases | Apache-2.0 | release-notes hashes; Windows Authenticode `Cloudflare, Inc.` (builder confirms) |

- **CPU target.** Linux and macOS x64 entries must run on baseline x86-64. The builder confirms from static-php-cli's build flags that no `-march` above x86-64 is set, and records it in PR 3. At runtime the probe catches the rest: a probe killed by `SIGILL` is `cpuUnsupported`.
- **macOS.** Files written by the core carry no quarantine attribute, so Gatekeeper never asks. arm64 binaries must be at least ad-hoc signed to run; the builder checks each with `codesign -dv` at pin time.
- **Sizes** go in the manifest exactly, and the UI shows them before downloading. As a guide: PHP 15–30 MB, Node 30–50 MB, Postgres 15–40 MB, MySQL 100–300 MB, Mailpit and Valkey under 20 MB.

#### 3.1.3 Install, verify, extract, probe

`installManaged(entry, deps): Promise<InstalledRuntime>` in `runtimes/managed/install.ts`, run per `sites.managed.install`:

1. **Refuse** a kind and version with no entry for this OS and CPU (`notAvailableHere`), a second install of the same pair, a third install at once (at most two run), and too little disk: `fs.statfs` must show at least three times `size` free (`diskFull`).
2. **Rules:** for each `hosts[]`, `gate.allow({ host, port: 443, protocol: 'https', purpose: { applet: 'sites', reason: 'download', source: { kind: 'download', jobId: installId } }, expiresAt: now + 2 h })`, revoked in a `finally`.
3. **Download** with `gate.fetch(url, { signal })` into `<dataDir>/runtimes/.partial/<installId>.download`, opened `wx`, `0600`. The body streams through a SHA-256 hash and a byte count. Past `size` it aborts (`sizeMismatch`). No chunk for 60 s aborts (`network`). Progress goes out at most 4 times a second.
4. **Verify:** the byte count equals `size` and the hash equals `sha256`, or the file is deleted (`checksumMismatch`). On Windows with a `signer`, `Get-AuthenticodeSignature` runs on the extracted `bin` (after step 5, before step 6) with the path passed in an environment variable, never in the command text. It must say `Valid` with that `O=` (`signatureInvalid`).
5. **Extract** (`runtimes/managed/extract.ts`) into `.partial/<installId>/`:
   - `tar.gz` through `tar` (`strict`, `preservePaths: false`); `zip` through `yauzl` (`lazyEntries`, `validateEntrySizes`); `tar.xz` (Linux only) through the system `tar --no-same-owner --no-same-permissions -xJf`, after a `-tvJf` listing is checked with the same rules.
   - **Refused** (`unsafeArchive`): absolute paths, drive letters, any `..` segment, backslashes in tar names, hard links, devices, FIFOs, a symlink whose target leaves the folder, more than 50,000 entries, or more than `unpackedMax` bytes.
   - setuid, setgid and sticky bits are cleared. Modes keep only the owner's execute bit.
   - A missing system `tar` or `xz` for a `tar.xz` entry is `extractorMissing`.
6. **Probe** the binary with `childEnv()`, 10 s: PHP `-r 'echo PHP_VERSION;'`, Node `--version`, `mysqld --version`, `postgres --version`, `valkey-server --version`, `mailpit version`, `cloudflared --version`. The output must contain the manifest's version (`probeFailed`). `SIGILL` is `cpuUnsupported`. A Linux loader error names the missing library (`missingLibrary`, `values.library`, e.g. MySQL's `libaio.so.1` on Ubuntu 24.04).
7. **Install atomically:** write `.installed` (`{ sha256, size, installedAt }`) inside the folder, then rename `.partial/<installId>/` to `<dataDir>/runtimes/<kind>/<version>/`. Delete the download.

At core start `.partial/` is deleted. A folder without `.installed` is ignored and removed.

**Discovery.** `managedRuntimes(dataDir, platform): Candidate<'managed'>[]` lists installed PHP and Node, and `phpRuntimeCandidates`, `nodeRuntimeCandidates` and `phpCandidates` append them after the host installs. So `code` gets a PHP on a machine with none, and nothing changes where one exists.

**Updates.** A newer {brand} release may carry a newer patch for an installed line (8.4.22 → 8.4.23). `sites.managed.list` then reports `update: '8.4.23'`. Update installs it beside the old one. Sites on automatic pick it at their next start. The old version can be removed once nothing running uses it.

**Remove** refuses a version a running site process or native service uses (`runtimeInUse`), then deletes the folder.

**Disk use** is computed when listing (a walk of the folder, cached until the next install or removal).

**The health ladder.** The `php` and `node` rungs gain the actions `installPhp` and `installNode` when no usable runtime satisfies the constraint and the manifest has a line that does. `values` carries `{ kind, version }`. `sites.fixCheck` starts that install and answers `{ process: null, installId }`.

### 3.2 System integration (13.16, SITES-16)

A **System integration** panel lists three rows: `.test` names, HTTPS (the local CA), and ports 80 and 443. Each row shows its state and mechanism, a **Preview** with the exact files, contents and commands, **Turn on** and **Undo**. Nothing happens without the preview, `requireApproval` (`provision`, confirm on `local`) and the OS's own prompt.

#### 3.2.1 The engine (PR 7): plan, preview, one prompt, check, record

```ts
type SystemStep =
  | { action: 'writeFile'; path: string; content: string; admin: boolean }     // atomic: temp file in the same folder, then rename; 0644
  | { action: 'removeFile'; path: string; expectSha256: string; admin: boolean } // only if the file is still what {brand} wrote
  | { action: 'replaceFile'; path: string; content: string; expectSha256: string; admin: boolean } // compare-and-swap (hosts)
  | { action: 'run'; argv: string[]; admin: boolean };
```

- **Plan.** `planChange(kind, mode: 'apply' | 'undo', env): { mechanism; steps: SystemStep[]; verify(): Promise<boolean> }`. `previewHash` is the SHA-256 of the canonical JSON of `{ kind, mode, mechanism, steps }`.
- **Apply.** `sites.system.apply { kind, previewHash }` re-plans, compares the hash (`PREVIEW_REQUIRED`), calls `requireApproval`, runs the admin steps as one elevated script and the rest as the user, then `verify()` reads the result back without admin. Only then does it write the `sites_system_changes` row. Undo does the same with `mode: 'undo'`, from the row.
- **The elevated script** (`system/elevate.ts`), one per change, so there is one OS prompt per change:
  - **macOS:** `osascript -e 'do shell script "<script>" with prompt "<text>" with administrator privileges'`. "User canceled" (-128) is `elevationCancelled`.
  - **Linux:** `pkexec /bin/sh -c <script>`. Exit 126 is `elevationCancelled`. No `pkexec`, or exit 127 (no agent), means **manual**: the panel shows the script with Copy and "Run it in a terminal with sudo, then press Check". {brand} never takes a password.
  - **Windows:** `powershell.exe -NoProfile -NonInteractive -Command Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','<base64 UTF-16LE>'`. A cancelled UAC prompt is `elevationCancelled`.
  - **What goes in:** a fixed template per OS. Paths come from a fixed list per mechanism. Every other value (a site name, a port, a fingerprint) matches its pattern first: names `^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*\.test$`, ports integers, fingerprints `^[0-9a-f]{40,64}$`. Then one function quotes it: the existing `shellQuote` (`core/src/util/shell-quote.ts`) for POSIX, and new `powershellQuote` and `applescriptString` beside it. File contents travel as base64 and are decoded by the script (`base64 -D`/`-d`, `[Convert]::FromBase64String`). `replaceFile` checks the file's SHA-256 inside the script before writing, and exits 3 (`changedOutside`) if it differs.
  - Unit tests render each template with hostile values (quotes, `$()`, backquotes, newlines, `%`, `^`) and assert they are refused or inert.
- **Drift.** `sites.system.list` re-reads every recorded target without admin. A target that no longer matches is `drifted`; Undo then removes only what is still {brand}'s and names the rest.
- **Leaving.** "Undo everything" runs each row's Undo in reverse order (ports, CA, names). The docs say to use it before uninstalling {brand}.

#### 3.2.2 `.test` names (PR 7)

| | macOS | Linux with systemd-resolved | Linux without it, and Windows |
|---|---|---|---|
| Mechanism | `resolverFile` | `resolvedDropIn` | `hostsBlock` (Q7) |
| Writes | `/etc/resolver/test`: a comment naming {brand} and Undo, `nameserver 127.0.0.1`, `port <sites.dnsPort>` | `/etc/systemd/resolved.conf.d/60-<exe>-test.conf`: `[Resolve]`, `DNS=127.0.0.1:<sites.dnsPort>`, `Domains=~test`; then `systemctl restart systemd-resolved` | `/etc/hosts` or `%SystemRoot%\System32\drivers\etc\hosts`: a block between `# BEGIN <brand.name> sites` and `# END <brand.name> sites`, one `127.0.0.1 <slug>.test` line per **main** site, through `replaceFile` |
| Names | every `*.test` name, branches too (`feature-x.shop.test`) | the same | main sites only; branch sites keep `<branch>.<slug>.localhost` |
| When sites change | nothing to do | nothing to do | the site view says "`shop.test` isn't in the hosts file yet" with **Update hosts file**, a re-apply whose preview lists the names. Never a prompt by itself |
| Undo | remove the file if it's still {brand}'s | remove the drop-in, restart resolved | remove the block, keeping every other byte and the file's line endings |

- **Detecting systemd-resolved:** `/etc/resolv.conf` resolves under `/run/systemd/resolve/` and `resolvectl` exists. resolved's built-in negative trust anchors already cover `test`, so DNSSEC doesn't interfere.
- **The responder** (PR 5): `listenLoopbackDns(port, { suffix: 'test' })` in `packages/egress`, a UDP socket on `127.0.0.1` only. It runs while the change is on with `resolverFile` or `resolvedDropIn`.
  - It answers only standard queries (QR 0, opcode 0, QDCOUNT 1, class IN, no compression in the question, labels ≤ 63, name ≤ 255).
  - `A` for `test` or any name under it gets `127.0.0.1`, TTL 60. `AAAA` and other types for those names get NOERROR with no answer. Anything else gets REFUSED. Malformed packets are dropped. Responses never exceed 512 bytes and echo the question's case.
  - The builder checks on Ubuntu 24.04 and Fedora that other names still resolve through the link's own DNS with the drop-in on, and records it in `e2e/manual-checks.yaml`. If they don't, Linux uses the hosts method too.
- **URLs.** With the change on, a site's names are `<slug>.test` (and branches' where the mechanism allows), served by the router on `sites.routerPort` (HTTP) and `sites.httpsPort` (HTTPS, §3.2.3). The router accepts a `.test` host for a route exactly as it accepts its `.localhost` host.

#### 3.2.3 The local CA and HTTPS (PRs 5, 6, 8)

**The CA** (`system/ca.ts`, `system/x509.ts`, PR 6). A small DER writer builds exactly three certificate shapes, all ECDSA P-256 with SHA-256 (`crypto.sign('sha256', tbs, { key, dsaEncoding: 'der' })`):

| | Root | Intermediate | Leaf |
|---|---|---|---|
| Subject | `CN=<brand.name> local sites CA (<user>@<host>)` | `CN=<brand.name> local sites` | none (SAN only) |
| Validity | 10 years from now − 1 h | the same | 90 days; renewed past 60 |
| Basic constraints | critical, CA, path length 1 | critical, CA, path length 0 | not a CA |
| Key usage | critical, keyCertSign, cRLSign | the same | critical, digitalSignature |
| Name constraints | critical, permitted dNSName `test` and `localhost` (Q6) | the same | — |
| Other | SKI | SKI, AKI | EKU serverAuth; SAN `<slug>.test`, `*.<slug>.test`, `<slug>.localhost`, `*.<slug>.localhost`; AKI |
| Key | generated in memory, **discarded** after signing the intermediate | stored in `sites_ca` as ciphertext through `core.secrets.encrypt` | in memory only |

- Serials are 16 random bytes with the top bit cleared.
- `ensureCa()` makes the CA when HTTPS is first previewed, so the preview can show the root's SHA-256 fingerprint.
- Undo of the trust deletes the `sites_ca` row: the intermediate key is gone. Turning HTTPS on again makes a new CA.
- With a weak secret backend (Linux `basic_text`), the panel says so before Turn on.

**Trust** (PR 8):

| | macOS (Q5) | Windows | Linux |
|---|---|---|---|
| Mechanism | `userKeychain` | `userRootStore` | `systemStore`, plus `nssDatabase` |
| Apply | `security add-trusted-cert -r trustRoot -k ~/Library/Keychains/login.keychain-db <root.pem>`; macOS asks for the user's password in its own dialog. No admin | `certutil -user -addstore Root <root.cer>`; Windows shows its own security warning. No admin | elevated: copy to `/usr/local/share/ca-certificates/<exe>-sites.crt` and `update-ca-certificates` (Debian, Ubuntu, openSUSE uses `/etc/pki/trust/anchors/`), or `/etc/pki/ca-trust/source/anchors/<exe>-sites.pem` and `update-ca-trust extract` (Fedora, RHEL), or `trust anchor --store` (Arch). Then, as the user, for each NSS database found (`~/.pki/nssdb`, Firefox profiles, the Firefox snap's) and only when `certutil` exists: `certutil -d sql:<db> -A -t C,, -n "<brand.name> sites CA" -i <root.pem>` |
| Undo | `security remove-trusted-cert <root.pem>`, then `security delete-certificate -Z <sha1> ~/Library/Keychains/login.keychain-db` | `certutil -user -delstore Root <serial>` | remove the anchor and run the same update tool; `certutil -D -n … -d sql:<db>` for each recorded database |
| Verify | `security find-certificate -a -Z` lists the SHA-1 | `certutil -user -verifystore Root <serial>` exits 0 | the anchor exists and the NSS entries list |

- The root PEM for these commands is written to `<dataDir>/sites/ca-<fingerprint>.pem` (`0600`, public data) and deleted after.
- A distro with none of the three tools is `unsupportedDistro`, with the manual path.
- The panel names the browsers each mechanism covers and says Firefox on macOS and Windows may need its own import.

**HTTPS on the router** (PR 5, egress; PR 6, core):
- `startLoopbackRouter` gains `httpsPort`. The worker listens with `tls` on `127.0.0.1` and `[::1]`, TLS 1.2 or later, ALPN `http/1.1`.
- New message `{ type: 'certs', certs: { names: string[]; cert: string; key: string }[] }`. `SNICallback` lowercases the name and matches it exactly or as one label under a wildcard. No match fails the handshake: there is no default certificate.
- `Host` without its port must equal the SNI name, or the response is 421. Its port must equal `httpsPort` (or be absent on 443).
- `X-Forwarded-Proto: https` and `X-Forwarded-Port: <httpsPort>`; every other rule is the HTTP listener's.
- The core issues leaves for every route's names at router start and on route changes, caches them by name set, and renews daily.
- `Site.url` becomes `https://<slug>.test[:port]` when names and the CA are on, `https://<slug>.localhost:<port>` when only the CA is on, and the Phase 2 URL otherwise. `directUrl` is unchanged. A branch run's `APP_URL` uses the site's URL at the time of the run.

#### 3.2.4 Ports 80 and 443 (PR 8)

- **macOS and Windows:** no system change. The row's toggle sets `sites.routerPort` to 80 and `sites.httpsPort` to 443 after probing both with `listenLoopback`. A busy port is refused with `portBusy` ("used by another program, often Herd, Valet or a web server"). Turning it off restores 8180 and 8443.
- **Linux:** mechanism `sysctl` (Q8). Apply writes `/etc/sysctl.d/60-<exe>-sites-ports.conf` with `net.ipv4.ip_unprivileged_port_start = 80` and runs `sysctl -w net.ipv4.ip_unprivileged_port_start=80`. The preview says this lets every program on the computer bind ports 80 and up. The previous value is read from `/proc/sys/net/ipv4/ip_unprivileged_port_start` and recorded. Undo removes the file and restores it. Then the same toggle sets the two settings.

#### 3.2.5 Records

`sites_system_changes` (migration 019): `kind TEXT PRIMARY KEY CHECK (kind IN ('testNames','caTrust','lowPorts'))`, `mechanism`, `steps` (JSON: the applied steps with each written file's SHA-256), `details` (JSON: names, fingerprint, serial, NSS databases, the previous sysctl value), `applied_at`.

#### 3.2.6 Opening `.test` and port-80 URLs (main, PR 9)

`isAllowedExternalUrl` additionally allows `http:` whose host matches `^([a-z0-9-]{1,63}\.)+test$`, and lets `http:` URLs to `*.localhost` or `*.test` omit the port (port 80). No credentials, as today. The tests add the refusals `http://shop.test.evil.com`, `http://evil.com/#.test`, `http://user@shop.test`, `http://127.0.0.1` without a port (unchanged), and `http://test.example`. This PR gets the coordinator's security review.

### 3.3 Native services (13.17, SITES-17)

**Kinds and lines:** `mysql-8.4`, `mariadb-11.8`, `postgres-18` (and `postgres-17`), `redis-<valkey line>`, `mailpit-1`. One instance per id, shared by every site of the user. Where §3.1.2 has no build for the OS, the instance is `available: false`, and the site's Services tab offers Phase 2's generated Compose service instead.

**Folders:** `<dataDir>/sites/services/<id>/` with `data/`, `logs/<id>.log` (rotated like site logs), `run/` (sockets, pid file) and the generated config, all `0700`/`0600`.

**Lifecycle** (`applets/sites/native/`):
- **Start** (`execute`, allow on `local`): the runtime must be installed (`serviceNotInstalled`, and the UI offers the install). An empty `data/` is initialised first. The instance spawns with `spawnInGroup` into its log, readiness is a TCP connect to its port (90 s, initialisation included), and crashes restart with the sites backoff (`machine.ts`).
- **Starting a site** whose `.env` points at an installed, stopped instance (loopback `DB_HOST` and `DB_PORT` equal to its port, or `REDIS_PORT`, or `MAIL_PORT`) starts the instance first.
- **Stop:** the kind's stop command, then SIGTERM to the group after 10 s, then SIGKILL after 5 more (`taskkill /T /F` on Windows only after the stop command fails).
- **Quit:** with `sites.stopOnQuit` on, the instances started this session get their stop commands, detached and unreferenced, as Phase 2's services do.
- **After a crash:** at start the core re-adopts instances from `native_services` by identity (`identity.ts`), or drops the row and kills nothing.
- **Remove:** `sites.native.remove { id, data }`. `data: false` stops it and forgets it, keeping `data/`. `data: true` is `destructive` with the id typed, and deletes the folder.
- **Ports:** the kind's standard port (3306, 5432, 6379, 1025 and 8025) when free, else the next free one, avoiding `sites.basePort`'s range, the router, HTTPS and DNS ports. Kept per instance.

**Per kind** (every bind is loopback; there are no passwords, Q10):

| Kind | Initialise | Run | Stop |
|---|---|---|---|
| `postgres` | `initdb -D data -U postgres -A trust -E UTF8 --no-locale --no-instructions`; then `pg_hba.conf` is rewritten to `local all all trust`, `host all all 127.0.0.1/32 trust`, `host all all ::1/128 trust` | `postgres -D data -c listen_addresses=127.0.0.1 -c port=<p> -c unix_socket_directories=<run>` (`''` on Windows) | `pg_ctl -D data stop -m fast -w -t 10` |
| `mysql` | `mysqld --no-defaults --initialize-insecure --datadir=data --basedir=<runtime>` | `mysqld --defaults-file=my.cnf`: `bind-address=127.0.0.1`, `port`, `mysqlx=OFF`, `socket` and `pid-file` under `run/`, `local_infile=0`, `skip-name-resolve`, `secure_file_priv=<id>/files`; Windows: `named_pipe=OFF`, `shared_memory=OFF` | `mysqladmin --no-defaults --protocol=TCP -h 127.0.0.1 -P <p> -u root shutdown` |
| `mariadb` | `mariadb-install-db --no-defaults --datadir=data --basedir=<runtime> --auth-root-authentication-method=normal` (Windows: `mariadb-install-db.exe --datadir=data`) | `mariadbd --defaults-file=my.cnf`, as MySQL without `mysqlx` | `mariadb-admin` … `shutdown` |
| `redis` | — | `valkey-server <conf>`: `bind 127.0.0.1 -::1`, `port`, `protected-mode yes`, `dir data`, `save 3600 1`, `appendonly no`, `daemonize no` | `valkey-cli -p <p> shutdown` |
| `mailpit` | — | `mailpit --smtp 127.0.0.1:<smtp> --listen 127.0.0.1:<ui> --database data/mailpit.db --disable-version-check` | SIGTERM |

**What the user sees:**
- **`.env` lines,** shown with Copy and never written. They reuse Phase 2's `envLines` (moved to `services/env-lines.ts`): `DB_CONNECTION`, `DB_HOST=127.0.0.1`, `DB_PORT`, `DB_DATABASE` (the site's slug with `_`), `DB_USERNAME` (`root` or `postgres`), `DB_PASSWORD=`; `REDIS_HOST`, `REDIS_PORT`; `MAIL_MAILER=smtp`, `MAIL_HOST`, `MAIL_PORT`.
- **Open in database:** `connections.quickConnect { url: 'mysql://root@127.0.0.1:<p>' }` (or `postgres://postgres@…`). The user creates the site's database there, through the safety gate.
- **Mailpit:** Open mail opens `http://127.0.0.1:<ui>` in the system browser (Q11). `sites.native.list` reads the unread count from `GET http://127.0.0.1:<ui>/api/v1/messages?limit=1` through `gate.fetch` (loopback), with a 1 s timeout.
- **A site's Services tab** lists the instances the site uses (`SiteServices.native`) beside its Compose services.

`native_services` (migration 019): `id TEXT PRIMARY KEY`, `kind`, `line`, `version`, `port`, `ui_port`, `pid`, `started_at`, `program`, `stop_requested`, `created_at`.

### 3.4 Sharing (13.18, SITES-18)

**What is exposed:** one running site's web (or node `dev`) process, through a share listener on the router's worker. Nothing else: not other sites, not the router, not Vite's dev server (§1.2 item 11), not native services.

| Kind | Listener | Tool | Public URL |
|---|---|---|---|
| `lan` | one private IPv4 address the user picks (`10/8`, `172.16/12`, `192.168/16`), OS-assigned port | none | `http://<address>:<port>/` and a QR code |
| `cloudflare` | `127.0.0.1`, OS-assigned port | `cloudflared tunnel --no-autoupdate --protocol http2 --metrics 127.0.0.1:0 --url http://127.0.0.1:<port>`; the managed cloudflared, or the user's own on `PATH` | parsed from its output: `^https://[a-z0-9-]+\.trycloudflare\.com$` within 30 s |
| `ngrok` | the same | the user's own `ngrok` only (Q13): `ngrok http 127.0.0.1:<port> --log stdout --log-format json --config <temp file>`, the file holding `version: 3`, `agent.web_addr: false`, `agent.update_check: false`; token in `NGROK_AUTHTOKEN` | the `url` of its "started tunnel" line, https only |
| `expose` | the same | the user's own `expose share http://127.0.0.1:<port>`; the builder confirms a token input that isn't argv, otherwise Expose keeps using its own stored token and {brand} stores none | its "Public HTTPS" line |

**The share listener** (PR 13, `packages/egress/src/share/`):
- The proxy core is the router's (header filter, limits, upgrades, pages), with one upstream: `127.0.0.1:<site port>`.
- It binds only loopback or a private address. `isPrivateAddress` refuses everything else, `0.0.0.0` and public addresses included, inside egress.
- **The share key** (on by default, Q12): 16 random bytes, hex. A request carrying `?share-key=<key>` gets a 302 to the same URL without it, plus `Set-Cookie: share_key=<key>; HttpOnly; SameSite=Lax; Path=/; Max-Age=<seconds left>` (and `Secure` on tunnels). Later requests need the cookie. Comparison is constant-time. Without the key: a 403 page that echoes nothing. The parameter and the cookie are removed before forwarding. WebSocket upgrades need the cookie too. With the key off (webhook testing), the dialog says anyone with the URL can reach the site.
- `Host` is forwarded as received. Client `Forwarded` and `X-Forwarded-*` headers are dropped (including `_` spellings). It sets `X-Forwarded-Proto` (`https` for tunnels, `http` for LAN), `X-Forwarded-Host`, and `X-Forwarded-For` (the LAN peer's address, or `127.0.0.1` for a tunnel).
- Worker messages: core → worker `{ type: 'shares', shares: ShareRoute[] }`; worker → core `{ type: 'share', id, port }` and `{ type: 'shareError', id, code }`.

**Lifecycle** (PR 14, `applets/sites/shares/`):
- **Start** needs a running site with a web port and an expiry (`minutes` ∈ 15, 60, 240, 480; default 60), then `requireApproval` `deploy` (confirm on `local`, Q14). The summary names the site, the kind, the address or service, the expiry and whether the key is on.
- **Tools** spawn with `spawnInGroup` and `childEnv()` plus the token variable. Their output goes to `<dataDir>/sites/<siteId>/logs/share.log` (shown as text in Logs, never elsewhere). The row is `site_shares`: `id`, `site_id`, `kind`, `pid`, `started_at`, `program`, `expires_at`.
- **Egress:** for a tunnel, one-off rules for the tool's hosts with source `{ kind: 'tunnel', id: shareId }`, reason `tunnel`, `expiresAt` the share's, and one `noteUse` each, revoked at the end. Cloudflare: `api.trycloudflare.com:443` (https), `region1.v2.argotunnel.com:7844` and `region2.v2.argotunnel.com:7844` (tcp). ngrok and Expose: the hosts their documentation names, which the builder lists in PR 14.
- **It ends** at expiry, on Stop, when the site stops or restarts on a new port, when the tool exits (`toolFailed`), when the LAN address disappears (checked every 30 s, `addressGone`), and at core close. On every end the listener closes, the tool's group is killed, the rules are revoked and the row goes. An expiry sends an OS notification ("shop is no longer shared").
- **At core start,** every `site_shares` row is stopped: an identity match is killed, anything else is dropped. A share never resumes.
- **Indicators:** a warning pill in the header ("Shared · 52 min left", with the URL, Copy, QR and Stop), a badge on the sidebar row and on the Home card, and the Logs tab's `share` log. All are visible while shared.
- **Tokens:** `sites.shares.setToken { kind, token }` encrypts through `core.secrets.encrypt` into `tunnel_secrets`. The renderer only ever learns `hasToken`. The token is decrypted at share start, put in the tool's environment, and dropped. It never appears in argv, logs, errors or the timeline.

**The `trustProxies` rung** (PR 14). A new check id after `appUrl`, Laravel only, run when the site's URL is `https:` or a share is on (`skipped` otherwise):
- It reads `bootstrap/app.php` (Laravel 11+) for `trustProxies(at: …)` naming `'*'` or `127.0.0.1`, else `app/Http/Middleware/TrustProxies.php`'s `$proxies`. Files only, no-follow, ≤ 1 MB.
- Covered is `ok`. A configuration that doesn't cover loopback is warning `proxiesNotTrusted`, with the snippet `->trustProxies(at: '127.0.0.1')` and Copy. Can't tell is `skipped`. {brand} never edits the file.

### 3.5 Parity with the server (13.21, SITES-21)

`sites.parity { projectId, environmentKey, siteId? }` → `SiteParity`. The hand-off `sites.compareEnvironment` (workflow 12) opens the parity view for that environment, comparing the Project's main site (or `siteId`).

- **Shared core first** (PR 16, deploy lane amendment, imports only, no behaviour change): `readEnvKeys`, `envKeysScript` and `env-keys.awk` move from `applets/deploy/` to `packages/core/src/servers/env-keys.ts`. deploy imports them from there.
- **Where the server's `.env` is** is deploy's knowledge. `packages/core/src/servers/environment-targets.ts` is a registry in the `site-targets.ts` style: `registerEnvironmentTargets(resolver)` and `resolveEnvironmentTarget({ projectId, environmentKey }): Promise<{ serverId: string; envFile: string; php: string | null } | null>`. deploy registers a resolver at start (amendment): `targetInfo`'s first server, `deployEnvFile(settings.path, strategy)`, and the recipe's `site.php`.
- **Local:** the site's `.env` is read in the core with `envRows`. Only names and an empty flag are kept, and values are dropped at once. Local PHP is the site's runtime. Extensions come from `{php} -m` (5 s).
- **Server:** `servers.open(serverId, origin, signal, 'sites')`, then `readEnvKeys(session, envFile)`. PHP is the recipe's `site.php`, else `probeServer`'s `cliDefault`. Extensions come from `/usr/bin/php<line> -m`, where `<line>` matches `^\d{1,2}\.\d{1,2}$`, else `php -m`.
- **Problems, never throws:** `noLocalSite`, `noServer`, `noDeployRecipe` (the env comparison is skipped and PHP still compared through the probe), `serverUnreachable`.
- **No approval** (read-only); the host key is verified as for every server session.
- **Names only:** the result is built from names. A test feeds `.env` files full of distinctive values and asserts none appears in the result, the core log or an error.

### 3.6 Simple mode, idle-suspend, adopting worktrees (13.22, SITES-22)

**Simple mode** (`sites.simpleMode`, default off; UI, PR 19):
- The site view becomes one Start button, the URL, and one plain sentence for the first failing rung with its action. The Recipe tab, argv, ports and the full ladder move behind **Details**.
- **Start** runs the ladder's actions in order, each behind its usual approval: `installPhp`/`installNode`, `composerInstall`, `packagesInstall`, `prepareEnv` (Q15). Then it starts.
- Recipe commands still need the "Run a program?" box. Simple mode never weakens an approval.

**`prepareEnv`** (PR 18, Q15). On a Laravel site with no `.env` and an `.env.example`, it copies the file exactly as `copyEnvExample` does (O_EXCL, no-follow, `0600`). Only when that copy created the file in this call, it runs `{php} artisan key:generate --force --no-interaction` as task `task-env`. Approval: `execute`.

**Idle-suspend** (`sites.idleMinutes`, 0–1,440, default 0 = off, Q16; PR 18):
- **Activity:** the router worker posts `{ type: 'activity', hosts }` every 30 s with the hosts it served. Past N minutes without a request since the last start, a running site with no share, no branch run in progress and no fix task is stopped with `SiteRuntime.suspended: true`.
- **Wake:** its route stays with `port: null, wake: true`. A request posts `{ type: 'wake', host }` and is parked (≤ 32 per host, ≤ 30 s). The core starts the site through `approvedLaunchPlan`. A site that needs approval isn't started, and the parked requests get the `stopped` page. Once the route has a running port, parked requests are proxied. After 30 s they get a "starting" page that refreshes every 2 s.
- **Elsewhere:** Open in browser on a suspended site starts it first. The setting's description says queue workers and the scheduler stop too.

**Adopting worktrees** (PR 18):
- `sites.branches.worktrees { projectId }` lists `git worktree list --porcelain` for the Project's main site, without the main checkout, each with its site id or null.
- `sites.branches.adopt { projectId, path }` accepts only a path git lists at that moment (realpath equal), with no site yet. It creates a branch site with `worktreeOwner: 'user'`, `database: null`, the worktree's own `.env` untouched, and the main site's recipe and approval key.
- **Remove** of an adopted site only forgets the record: the plan's `worktree` and `database` steps are `skipped` with reason `notCreatedHere`. Reset database is refused.
- The record holds the path, as other branch sites' worktree paths do.

### 3.7 What 13.19 and 13.20 need (out of this plan)

- **13.19, clone from main and seed snapshots** needs a snapshot/clone service spec shared with `database`'s backup and restore:
  - the method per engine (Postgres `CREATE DATABASE … TEMPLATE`, which needs no other sessions; MySQL dump and load; SQLite file copy), where snapshots live and their disk cap;
  - the safety-gate origin (`restore`, or a new one) and how a clone's statements are previewed;
  - masking or excluding personal data, retention, and whether snapshots are encrypted.
  Native services (§3.3) make same-server clones cheap.
- **13.20, the request inspector** needs a capture service spec:
  - where capture happens (the router now terminates TLS, so it can see HTTPS);
  - what is kept (lines, headers, bodies up to a cap), how cookies, `Authorization` and secret-looking fields are redacted, and where it's stored and for how long;
  - the worker's performance budget, and what `sites.openRequest`'s `requestId` refers to (workflow 6).

## 4. Security

### 4.1 The checklist, per PR

The reviewing-for-security rows: #1 IPC, #2 windows, #3 URLs, #4 HTML, #5 SQL, #6 commands, #7 paths, #8 untrusted input, #9 secrets, #10 dependencies. Each PR answers its rows with file:line.

| PR | Rows | Design answer |
|---|---|---|
| 1 contract | #8 #9 | Every param bounded. `previewHash` 64 hex; `token` 1–512 printable ASCII, write-only (no result carries it); `minutes` from the fixed list; native ids by pattern; `path` for adopt ≤ 4,096 with no NUL. No link starts a share, a system change or an install: none of the new methods is a hand-off. |
| 2 installer | #6 #7 #8 #10 | Manifest-only URLs, https, hosts allow-listed per install with expiring rules. Size and hash checked before extraction. Extraction refuses traversal, links out, hard links, devices, oversize and setuid. The probe runs pinned content with `childEnv()`. Authenticode is checked with the path in an environment variable. `tar` is ISC; run `pnpm licenses:check`. |
| 3 discovery | #6 #7 | Managed binaries come only from `<dataDir>/runtimes/<kind>/<version>/` with `.installed`, and are listed after host installs. `fixCheck`'s install actions take no URL or version from the renderer, only the rung's manifest pick. |
| 4, 9, 12, 15, 17, 19 UI | #3 #4 #9 | Text only (no `v-html`; the QR is a matrix of `<rect>`s). URLs open through `shell.openExternal`. Tokens go through a write-only field that is cleared after save. No share, change or install starts without the user's press. PR 9's main change is in §3.2.6. `uqr` is MIT. |
| 5 egress DNS and HTTPS | #6 #8 | UDP on `127.0.0.1` only, strict parsing, ≤ 512-byte replies, REFUSED outside `.test`. TLS: no default certificate, SNI must match a route, `Host` must equal SNI (421), TLS ≥ 1.2. The worker logs nothing about requests. |
| 6 CA and HTTPS core | #9 | The root key never leaves memory and is discarded after one signature. The intermediate key is stored encrypted and decrypted only into the worker's secure contexts. Name constraints on both CA certificates are critical. Leaves last 90 days. Fingerprints, never keys, appear in previews and records. |
| 7 engine and `.test` | #6 #7 #8 | One fixed template per OS. Values pattern-checked then quoted by one function. Contents in base64. Paths from a fixed list. `replaceFile` is compare-and-swap. The preview hash binds apply to what the user saw. One OS prompt per change. No password ever passes through {brand}. Undo removes only what the record says, and only if it is still {brand}'s. |
| 8 trust and ports | #6 #7 #9 | Trust is scoped to the user where the OS allows (macOS, Windows). The Linux anchor goes under a {brand}-named file. The NSS databases changed are recorded for Undo. The sysctl change states its system-wide effect and records the previous value. |
| 10, 11 native services | #6 #7 #9 | {brand}-built argv and generated configs only. Every listener on loopback, MySQL's X plugin off, Postgres `pg_hba` loopback-only. No passwords, by decision (Q10). Data folders `0700`. Remove with data is `destructive` and typed. The unread count is the only thing read from Mailpit, over loopback. |
| 13 share listener | #6 #8 | Binds loopback or a private address only (`isPrivateAddress` in egress). The key gate is constant-time, the key is stripped before forwarding, and the cookie is HttpOnly. Client forwarding headers are dropped, underscore spellings included. Absolute-form, `CONNECT` and unknown upgrades are refused. One upstream only. |
| 14 shares core | #6 #9 | Tools as argv from `PATH` or the managed folder. Tokens only in the child's environment. ngrok's local inspector is off (`web_addr: false`). The public URL is pattern-checked before display. Expiry is required. Every end path kills the group and revokes the rules. Orphans are killed at start by identity. A failing tool's output goes to `share.log` only, never into an error message or `detail` (`redact()` scrubs fields, not text). The `trustProxies` reader reads files only. |
| 16 parity | #6 #9 | Names only; values dropped as they're parsed. The remote commands are fixed text with a pattern-checked version. The server session goes through `servers.open` (host keys verified). deploy's code moves without behaviour change. |
| 18 idle, adopt, prepareEnv | #6 #7 | A wake starts only through `approvedLaunchPlan`, so a changed recipe can't run on a request. Adopt accepts only paths git lists now. Adopted worktrees are never deleted and their databases never dropped. `key:generate` runs only on a `.env` this call created. |

### 4.2 The Phase 2 review rules, applied here

- **"What the user approved is what runs"** (#260, #265): system changes bind to `previewHash`; shares re-check the site's port at start; installs check the manifest's hash, not a value from the renderer.
- **Header spoofing** (#261): the HTTPS and share listeners reuse the router's filter, including `_` spellings.
- **Half-open sockets and crash paths** (#261): the TLS and share listeners get the same `destroySoon`, error listeners and `EAFNOSUPPORT` handling as the HTTP listener, with tests.
- **Interpolated or tool output reaching the renderer** (#265): tunnel output is shown only in the site's Logs tab; native service logs stay in the site view; Mailpit's count is a number.
- **Links on Windows** (#265, #270): every file {brand} reads under a project or runtime folder is checked with `lstat` first.

### 4.3 The two high-risk parts

- **The CA.** A trusted root is a master key for TLS on that computer. So:
  - the root key exists for one signature and is gone;
  - both CA certificates are limited to `test` and `localhost`;
  - leaves are short-lived and in memory;
  - trust is per user where the OS allows;
  - Undo removes the trust and destroys the intermediate key.
  The tests prove a leaf for a real domain fails chain validation even when signed by the real intermediate.
- **Sharing** turns a development site (often in debug mode, sometimes with known-vulnerable debug tooling) into something other people can reach. So:
  - never by default, and never resumed;
  - an expiry is always set;
  - a key is required by default;
  - one site, one upstream;
  - a visible pill while it lasts;
  - every end path tested, including a crash.

## 5. Contract items (PR 1, 2.32.0)

New files in `packages/contracts/src/applets/sites/`: `managed.ts`, `system.ts`, `native.ts`, `shares.ts`, `parity.ts`. Bounds are as §4.1 says.

**Managed runtimes (`managed.ts`):**
- `MANAGED_RUNTIME_KINDS = ['php', 'node', 'mysql', 'mariadb', 'postgres', 'redis', 'mailpit', 'cloudflared']`.
- `ManagedRuntime { kind; version; line; size: number; diskBytes: number | null; state: 'available' | 'installing' | 'installed'; update: string | null; inUse: boolean; host: string; licence: string }`.
- `RUNTIME_INSTALL_PROBLEMS = ['network', 'sizeMismatch', 'checksumMismatch', 'signatureInvalid', 'unsafeArchive', 'diskFull', 'probeFailed', 'cpuUnsupported', 'missingLibrary', 'extractorMissing']`.

**System (`system.ts`):**
- `SYSTEM_CHANGE_KINDS = ['testNames', 'caTrust', 'lowPorts']`.
- `SYSTEM_MECHANISMS = ['resolverFile', 'resolvedDropIn', 'hostsBlock', 'userKeychain', 'userRootStore', 'systemStore', 'sysctl']`.
- `SystemStep` (§3.2.1, with `content` ≤ 64 KiB).
- `SystemChange { kind; available: boolean; state: 'off' | 'on' | 'drifted'; mechanism: SystemMechanism | null; appliedAt: string | null; problem: SystemProblem | null; detail: { names?: string[]; fingerprint?: string; nss?: number; manual?: boolean } }`.
- `SYSTEM_PROBLEMS = ['elevationCancelled', 'elevationFailed', 'noElevation', 'changedOutside', 'portBusy', 'unsupportedDistro', 'weakSecretBackend']`.

**Native services (`native.ts`):**
- `NATIVE_SERVICE_KINDS = ['mysql', 'mariadb', 'postgres', 'redis', 'mailpit']`; `NativeServiceIdSchema` `^(mysql|mariadb|postgres|redis|mailpit)-\d{1,2}(\.\d{1,2})?$`.
- `NativeService { id; kind; line; version: string | null; available: boolean; state: 'notInstalled' | 'stopped' | 'starting' | 'running' | 'stopping' | 'crashed'; port: number | null; uiPort: number | null; dataBytes: number | null; problem: SiteProblem | null; usedBy: string[]; env: { key: string; value: string }[]; unread: number | null }`.
- `SiteServices.native: { id; kind; state; port }[]`, default `[]`.

**Shares (`shares.ts`):**
- `SHARE_KINDS = ['lan', 'cloudflare', 'ngrok', 'expose']`; `SHARE_MINUTES = [15, 60, 240, 480]`.
- `SiteShare { kind; state: 'starting' | 'on' | 'failed'; url: string | null; address: string | null; startedAt: string; expiresAt: string; requireKey: boolean; problem: ShareProblem | null }`; `Site.share: SiteShare | null`.
- `ShareTool { kind: 'cloudflare' | 'ngrok' | 'expose'; binary: string | null; version: string | null; managed: boolean; hasToken: boolean; tokenNeeded: boolean }`.
- `SHARE_PROBLEMS = ['toolNotFound', 'tokenMissing', 'toolFailed', 'urlNotFound', 'expired', 'siteStopped', 'addressGone', 'viteNotShared']`.

**Parity (`parity.ts`):** `SiteParity` (§3.5): `site`, `server`, `env: { key; local: 'set' | 'empty' | 'missing'; server: 'set' | 'empty' | 'missing' | 'unknown' }[]` (≤ 1,000, keys by `DEPLOY_ENV_NAME_PATTERN`), `localEnv`, `serverEnv`, `truncated`, `php: { local; server; match: 'same' | 'patch' | 'minor' | 'major' | 'unknown' }`, `extensions: { name; local: boolean; server: boolean }[]` (differences only, ≤ 200), `problems`.

**Existing types:**
- `SITE_CHECK_IDS` gains `trustProxies` after `appUrl`. `SITE_CHECK_ACTIONS` gains `installPhp`, `installNode` and `prepareEnv`. `sites.fixCheck`'s result gains `installId?: string`.
- `SITE_PROBLEMS` gains `proxiesNotTrusted`, `serviceNotInstalled`.
- `SITES_REASONS` gains `notAvailableHere`, `runtimeInUse`, `notSharable`, `notCreatedHere`.
- `SiteRuntime.suspended: boolean` (default false). `SiteBranch.worktreeOwner?: 'sites' | 'user'` (absent means `sites`).

**Methods** (20 new):

| Method | Params → result | Impl |
|---|---|---|
| `sites.managed.list` | `{}` → `ManagedRuntime[]` | 13.15 |
| `sites.managed.install` | `{ kind, version }` → `{ installId }` | 13.15 |
| `sites.managed.cancel` | `{ installId }` → null | 13.15 |
| `sites.managed.remove` | `{ kind, version }` → null | 13.15 |
| `sites.system.list` | `{}` → `SystemChange[]` | 13.16 |
| `sites.system.preview` | `{ kind, undo?: true }` → `{ previewHash; kind; undo; mechanism; steps: SystemStep[]; manual: boolean; script: string \| null }` (`script` only when manual) | 13.16 |
| `sites.system.apply` | `{ kind, previewHash }` → `SystemChange` | 13.16 |
| `sites.system.undo` | `{ kind, previewHash }` → `SystemChange` | 13.16 |
| `sites.system.check` | `{ kind }` → `SystemChange` (the manual path's Check) | 13.16 |
| `sites.native.list` | `{}` → `NativeService[]` | 13.17 |
| `sites.native.start` / `stop` | `{ id }` → `NativeService` | 13.17 |
| `sites.native.logs` | `{ id, tail?: 1–2000 }` → `{ lines: string[]; truncated: boolean }` | 13.17 |
| `sites.native.remove` | `{ id, data: boolean, typed?: string }` → null | 13.17 |
| `sites.shares.tools` | `{}` → `{ tools: ShareTool[]; addresses: { name: string; address: string }[] }` | 13.18 |
| `sites.shares.start` | `{ siteId, kind, minutes, requireKey: boolean, address?: string }` → `SiteShare` | 13.18 |
| `sites.shares.stop` | `{ siteId }` → null | 13.18 |
| `sites.shares.setToken` | `{ kind: 'ngrok' \| 'expose', token: string \| null }` → null | 13.18 |
| `sites.parity` | `{ projectId, environmentKey, siteId? }` → `SiteParity` | 13.21 |
| `sites.branches.worktrees` | `{ projectId }` → `{ path; branch: string \| null; head: string; siteId: string \| null }[]` (≤ 100) | 13.22 |
| `sites.branches.adopt` | `{ projectId, path }` → `Site` | 13.22 |

**Events:**
- `sites.managed.progress` (broadcast, ≤ 4/s): `{ installId, kind, version, step: 'download' | 'verify' | 'extract' | 'probe', state: 'running' | 'done' | 'failed' | 'cancelled', received, total, problem }`.
- `sites.system.changed` (broadcast): `{ kind }`.
- `sites.native.changed` (broadcast, ≤ 4/s per id): `{ id }`.

Shares ride on `sites.changed` (`reason: 'updated'`), since `Site.share` changes.

**Settings** (+4): `sites.dnsPort` int(1024, 65,535), default 15353; `sites.httpsPort` int(80, 65,535), default 8443; `sites.simpleMode` boolean, default false; `sites.idleMinutes` int(0, 1,440), default 0.

**Elsewhere:** nothing. The `sites.compareEnvironment` hand-off already exists. `EgressSource` already has `download` and `tunnel`. `version.ts` is 2.32.0, or the next free minor at merge.

## 6. PRs in order

Sizes: S < 1 day, M about 1 day, L about 2 days. Four workers at most. Every PR branches from `origin/dev` and opens against `dev`. "Sites core" below means `packages/core/src/applets/sites/**` and `packages/core/test/sites/**`; "sites app" means `packages/app/src/applets/sites/**` with its browser specs, `e2e/specs/sites-*.spec.ts` and `e2e/pages/sites.ts`.

| # | PR (branch) | WP | Depends on | Lane (owns · may touch) | Size |
|---|---|---|---|---|---|
| 1 | Contract 2.32.0, mock, contract cases (`contracts/sites-phase-3`) | all | — | `packages/contracts/**`, `packages/mock-core/src/applets/sites/**`, `mock-core/src/fixtures/scenarios.ts`, `test/contract/sites.contract.ts` · core stubs and compile fixes, app compile fixes, `mock-core/test/**` | L |
| 2 | Core: the managed-runtime installer (`wp/sites-13.15a-installer`) | 13.15 | 1 | `packages/core/src/runtimes/managed/**`, `packages/core/test/runtimes/managed/**` · `packages/core/package.json`, `pnpm-lock.yaml` (`tar`) | M |
| 3 | Core: managed PHP and Node, `sites.managed.*`, install actions, pinned entries (`wp/sites-13.15b-managed`) | 13.15 | 2 | `runtimes/{candidates,php,node,index}.ts` and their tests, sites core · `scripts/runtimes-pin.mjs` (new) | M |
| 4 | UI: runtimes panel and install actions (`wp/sites-13.15c-runtimes-ui`) | 13.15 | 1 | sites app, `sites-runtimes.spec.ts` | M |
| 5 | Egress: `.test` DNS responder and HTTPS on the router (`wp/sites-13.16a-egress`) | 13.16 | 1 | `packages/egress/**` · `e2e/manual-checks.yaml` | M |
| 6 | Core: the local CA and HTTPS wiring (`wp/sites-13.16b-ca`) | 13.16 | 5 | sites core (`system/{ca,x509}.ts`, `router.ts`, `view.ts`), migration `019-sites-phase3.sql` (every Phase 3 table), `store/sqlite/sites.ts`, `store/{types,memory}.ts` | M |
| 7 | Core: the system-change engine, elevation, `.test` names (`wp/sites-13.16c-engine`) | 13.16 | 6 | sites core (`system/{elevate,changes,names,hosts}.ts`, `handlers/system.ts`) · `core/src/util/shell-quote.ts` (two new functions), `e2e/manual-checks.yaml` | L |
| 8 | Core: CA trust and ports (`wp/sites-13.16d-trust`) | 13.16 | 7 | sites core (`system/{trust,ports}.ts`) · `e2e/manual-checks.yaml` | M |
| 9 | UI: System integration panel; main opens `.test` URLs (`wp/sites-13.16e-system-ui`) | 13.16 | 1 | sites app, `sites-system.spec.ts` · `apps/desktop/src/main/dialog-options.ts` and its test (security review) | M |
| 10 | Core: native services engine, Postgres and Mailpit (`wp/sites-13.17a-native`) | 13.17 | 3, 6 | sites core (`native/**`, `handlers/native.ts`, `services/env-lines.ts`) | L |
| 11 | Core: MySQL, MariaDB and Redis, pinned entries (`wp/sites-13.17b-native-db`) | 13.17 | 10 | sites core (`native/{mysql,mariadb,redis}.ts`), `runtimes/managed/manifest.json` | M |
| 12 | UI: native services (`wp/sites-13.17c-native-ui`) | 13.17 | 1 | sites app, `sites-native.spec.ts` | M |
| 13 | Egress: share listeners (`wp/sites-13.18a-share-proxy`) | 13.18 | 5 | `packages/egress/**` | M |
| 14 | Core: shares, tokens, `trustProxies` (`wp/sites-13.18b-shares`) | 13.18 | 13, 6 | sites core (`shares/**`, `health/trust-proxies.ts`, `handlers/shares.ts`), `runtimes/managed/manifest.json` (cloudflared) · `e2e/manual-checks.yaml` | M |
| 15 | UI: Share dialog, QR, indicators, tokens (`wp/sites-13.18c-share-ui`) | 13.18 | 1 | sites app, `sites-share.spec.ts` · `packages/app/package.json`, `pnpm-lock.yaml` (`uqr`) | M |
| 16 | Core: parity (`wp/sites-13.21a-parity`) | 13.21 | 1 | sites core (`parity.ts`, `handlers/parity.ts`), `packages/core/src/servers/{env-keys,environment-targets}.ts` (new) · `packages/core/src/applets/deploy/{env,service}.ts`, `deploy/runner/*` and their tests (move and registration only; lane amendment) | M |
| 17 | UI: parity view and `sites.compareEnvironment` (`wp/sites-13.21b-parity-ui`) | 13.21 | 1 | sites app, `sites-parity.spec.ts` | S |
| 18 | Core and egress: idle-suspend, adopt worktrees, `prepareEnv` (`wp/sites-13.22a-core`) | 13.22 | 5, 13 | sites core, `packages/egress/src/router/**` (activity and wake) | M |
| 19 | UI: simple mode, idle setting, adopt worktrees (`wp/sites-13.22b-ui`) | 13.22 | 1 | sites app, `sites-simple.spec.ts` | M |

**Waves:**
- **Wave 0:** PR 1 alone.
- **Wave 1:** PR 2, PR 5, PR 16, and one UI PR (4).
- **Wave 2:** PR 3 (after 2), PR 6 (after 5), PR 13 (after 5), PR 9.
- **Wave 3:** PR 7 (after 6), PR 10 (after 3 and 6), PR 12, PR 17.
- **Wave 4:** PR 8 (after 7), PR 11 (after 10), PR 14 (after 13), PR 15.
- **Wave 5:** PR 18 (after 13), PR 19.

The UI PRs build against the mock and can move between waves to fill a free worker. PRs 5, 13 and 18 share `egress/src/router/`; the order keeps one open at a time. PR 6 creates migration 019 for every Phase 3 table, so later core PRs add no migration.

### PR 1 — Contract 2.32.0, with the mock and the contract cases — L

Title: `feat(contracts): sites Phase 3 (2.32.0, SITES-15 to SITES-18, SITES-21, SITES-22)`.

**Files:** create `applets/sites/{managed,system,native,shares,parity}.ts` and `__tests__/phase3.test.ts`. Modify `applets/sites/{sites,services,methods,events,index}.ts`, `settings.ts`, `version.ts`, `__tests__/{catalog,settings,schemas}.test.ts`, the mock's sites folder and scenarios, and `test/contract/sites.contract.ts`.

**Interfaces (produces):** everything in §5.

- [ ] **Step 1: write the failing tests** (`phase3.test.ts`, `catalog.test.ts`, `settings.test.ts`, `schemas.test.ts`):
  - `previewHash` refuses 63 hex characters; `token` refuses a space, an empty string and 513 characters; `minutes: 30` is refused; `sites.native.remove` refuses an id `mysql-8.4;rm`; `adopt`'s `path` refuses a NUL; `SystemStep.content` refuses 64 KiB + 1 byte.
  - No result schema has a `token` key (walk every `sites.*` result schema).
  - `SITE_CHECK_IDS` order: `trustProxies` follows `appUrl`; `SITE_CHECK_ACTIONS` lists the three new actions.
  - The catalogue has the 20 methods and 3 events; settings has the four keys with their defaults; the version is `2.32.0`.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/contracts`. Expected: FAIL on the new cases.
- [ ] **Step 3: implement the schemas and the version.** Core stubs answer `UNSUPPORTED` naming the WP. `view.ts` sets `share: null` and `runtime.suspended: false`.
- [ ] **Step 4: the mock.**
  - `?scenario=sites`: managed PHP 8.4 installed, PHP 8.5 and Node 24 available (an install plays progress and finishes), Node 22 with an update; the three system rows off; native `postgres-18` running, `mysql-8.4` not installed, `redis` unavailable on darwin; shop's tools have cloudflared managed, ngrok without a token; parity for shop's `production` environment with two keys missing on the server and a PHP minor difference; one worktree without a site.
  - New scenario `sites-shared`: shop shared through Cloudflare with 52 minutes left, `.test` and HTTPS on (`https://shop.test`).
  - Apply and undo flip the mock's rows; a `lowPorts` preview on Linux returns `manual: true` with a script.
- [ ] **Step 5: contract cases,** each `mockOnly` until its core PR: managed list (`13.15`; install stays `mockOnly`, §2 item 1); system list and preview (`13.16`); native list (`13.17`); shares tools (`13.18`); parity with no server gives `noServer` (`13.21`); worktrees on a temp repo (`13.22`).
- [ ] **Step 6: run them and see them pass.** Run: `pnpm test:unit packages/contracts packages/mock-core` and `pnpm exec vitest run test/contract/sites.contract.ts`. Expected: PASS.
- [ ] **Step 7: commit and open the PR.** Tell the coordinator, so they can write §5.ai.

### PR 2 — Core: the managed-runtime installer (13.15a) — M

**Files:** create `runtimes/managed/{manifest,install,download,extract,layout,index}.ts`; tests `test/runtimes/managed/{manifest,managed-install,extract,layout}.test.ts` with fixture archives built in the test (`tar` and `yazl`) and a loopback HTTP server.

**Interfaces (produces):**
- `ManifestSchema`, `loadManifest(json): ManifestEntry[]`, `entryFor(manifest, kind, version, platform, arch): ManifestEntry | null`.
- `installManaged(entry, deps: { gate: EgressGate; dataDir: string; installId: string; signal: AbortSignal; onProgress(p: InstallProgress): void; platform: NodeJS.Platform; run?: Runner }): Promise<InstalledRuntime>`, where `InstalledRuntime = { kind, version, path: string, bin: string }`.
- `InstallError` with `problem: RuntimeInstallProblem` and `values?`.
- `installedRuntimes(dataDir): InstalledRuntime[]`, `removeRuntime(dataDir, kind, version): Promise<void>`, `cleanPartial(dataDir): Promise<void>`.

- [ ] **Step 1: write the failing tests.**
  - `managed-install.test.ts`, against a loopback server that the test's manifest names. Loopback is allowed by `gate.fetch`; the schema's https-only rule is bypassed by a test-only `loadManifest(json, { allowLoopback: true })`. Cases:
    - a good archive installs, with `.installed` written last and the folder renamed;
    - a wrong hash gives `checksumMismatch` and leaves no file;
    - a body one byte longer gives `sizeMismatch` and aborts the stream;
    - a redirect to an unlisted host gives `network`;
    - cancel mid-stream leaves nothing;
    - a probe printing another version gives `probeFailed`;
    - a probe killed by `SIGILL` (a script that kills itself) gives `cpuUnsupported`;
    - too little disk (a faked `statfs`) gives `diskFull`.
  - `extract.test.ts` refuses each Review focus item 1 entry (`../x`, `/abs`, `C:\x`, a symlink to `/etc`, a hard link, a FIFO, a setuid file, 50,001 entries, `unpackedMax` + 1 byte) for tar and zip. It accepts Node's relative `bin/npm` symlink shape.
  - `layout.test.ts`: `cleanPartial` removes `.partial`, and a folder without `.installed` isn't listed.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/core/test/runtimes/managed`. Expected: FAIL.
- [ ] **Step 3: implement** per §3.1.3. Add `tar` 7.5.22 to `@suite/core` by editing `package.json` and running `pnpm install` (never a filtered `pnpm add`), then `pnpm licenses:check`.
- [ ] **Step 4: run them and see them pass.** Expected: PASS.
- [ ] **Step 5: commit.**

### PR 3 — Core: managed PHP and Node, `sites.managed.*`, install actions (13.15b) — M

**Files:** modify `runtimes/{candidates,php,node,index}.ts` and their tests; create sites core `managed.ts` and `handlers/managed.ts`; modify `checks.ts` (actions), `service.ts` (`fixCheck` install), and `runtimes/managed/manifest.json` (PHP 8.2–8.5 and Node 22, 24 for every OS and CPU in §3.1.2). Create `scripts/runtimes-pin.mjs`. Tests: `test/runtimes/managed-discovery.test.ts`, `test/sites/managed.test.ts`.

**Interfaces:**
- Consumes PR 2's `installManaged`, `installedRuntimes`, `removeRuntime`, `entryFor`.
- Produces `managedCandidates(dataDir, platform): Candidate<'managed'>[]`, appended by `phpRuntimeCandidates`, `nodeRuntimeCandidates` and `phpCandidates`; and `managedService(core): { list(): ManagedRuntime[]; install(kind, version, origin): { installId }; cancel(id): void; remove(kind, version): Promise<void>; inUse(path): boolean }`.

- [ ] **Step 1: write the failing tests.**
  - With a fake filesystem, managed PHP is listed after Homebrew. On a tie, Homebrew's 8.4 wins `pickPhp`. With no host PHP, `findPhp('')` returns the managed one.
  - `list` joins the manifest with installed folders and reports `update` when a newer patch of an installed line exists.
  - `remove` refuses a version a running process uses (`runtimeInUse`).
  - The `php` rung offers `installPhp` with `values: { kind: 'php', version: '8.4.x' }` for constraint `^8.4` with no runtime, and `fixCheck({ action: 'installPhp' })` answers an `installId`.
  - Progress events are throttled to 4 a second.
  - The manifest entries all parse, are https, and name their host in `hosts`.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/core/test/runtimes packages/core/test/sites/managed.test.ts`. Expected: FAIL.
- [ ] **Step 3: implement.** Pin each entry with `scripts/runtimes-pin.mjs`. Record in the PR: each upstream cross-check, the manual GPG check of Node's `SHASUMS256.txt`, the static-php-cli CPU flags, and `codesign -dv` for the macOS arm64 binaries.
- [ ] **Step 4: run them and see them pass,** then drop the `13.15` `mockOnly` tags except install's.
- [ ] **Step 5: commit.**

### PR 4 — UI: runtimes panel and install actions (13.15c) — M

**Files:** sites app `components/RuntimesPanel.vue`, `stores/managed.ts`, the `PhpPicker` "Get PHP …" entry, `SiteHealth`'s install action, locale strings; `packages/app/test/browser/sites-runtimes.spec.ts`, `e2e/specs/sites-runtimes.spec.ts`.

**Test ids:** `sites.runtimes.open`, `sites.runtimes.panel`, `sites.runtimes.row.<kind>-<version>`, `.install`, `.cancel`, `.update`, `.remove`, `.progress`, `sites.runtimes.confirm`, `sites.settings.getPhp`.

- [ ] **Step 1: write the failing browser spec:**
  - the panel lists PHP 8.4 as installed and 8.5 as available with its size, host and licence;
  - Install asks for confirmation naming the host and size, then shows progress until installed;
  - Cancel returns the row to available;
  - Remove is disabled with "In use" while shop runs;
  - the `php` rung's action installs;
  - keyboard-only walk; light and dark screenshots.
- [ ] **Step 2: run it and see it fail.** Run: `docs/superpowers/coordinator/check-slot.sh pnpm exec playwright test packages/app/test/browser/sites-runtimes.spec.ts --project browser`. Expected: FAIL.
- [ ] **Step 3: implement.**
- [ ] **Step 4: run it and see it pass.** Write the e2e spec (install from a loopback manifest is out of reach, so it walks the panel and the rung); don't run it.
- [ ] **Step 5: commit.**

### PR 5 — Egress: `.test` DNS responder and HTTPS on the router (13.16a) — M

**Files:** create `egress/src/dns/responder.ts`, `egress/src/router/tls.ts`, `egress/src/testing/tls.ts` (`verifyChain`); modify `router/{proxy,client,worker}.ts` and `index.ts`. Tests: `test/dns-responder.test.ts`, `test/router-tls.test.ts`.

**Interfaces (produces):**
- `listenLoopbackDns(port: number, options: { suffix: 'test' }): Promise<{ port: number; close(): Promise<void> }>`.
- `startLoopbackRouter({ port, httpsPort?, pages, workerFile? })`; `LoopbackRouter.setCerts(certs: { names: string[]; cert: string; key: string }[])`; `LoopbackRouter.httpsPort: number | null`.
- `ToRouterWorker` gains `{ type: 'certs'; certs }`; `FromRouterWorker` gains `{ type: 'httpsListening'; port }` and `{ type: 'httpsError'; code }`.
- From `@suite/egress/testing`: `verifyChain({ ca: string; chain: string[]; servername: string }): Promise<boolean>`, a real TLS handshake on loopback.

- [ ] **Step 1: write the failing tests.**
  - DNS:
    - `A shop.test` gives `127.0.0.1`; `A SHOP.Test` echoes the case;
    - `AAAA shop.test` gives NOERROR with no answer;
    - `A example.com` gives REFUSED;
    - a packet with QDCOUNT 2, a compression pointer, a 64-character label or 3 bytes gets no reply;
    - the socket's address is `127.0.0.1`.
  - TLS, with throwaway certificates built in the test:
    - a request with SNI `shop.test` and `Host: shop.test:<port>` reaches the site with `X-Forwarded-Proto: https`;
    - an unknown SNI fails the handshake;
    - `Host` differing from SNI gives 421;
    - TLS 1.1 is refused;
    - a WebSocket upgrade works over TLS;
    - client `X-Forwarded_Proto: http` is dropped;
    - the `destroySoon` and `EAFNOSUPPORT` paths match the HTTP listener's.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/egress`. Expected: FAIL.
- [ ] **Step 3: implement.** Add the manual check "`.test` resolves with the responder" per OS to `e2e/manual-checks.yaml`.
- [ ] **Step 4: run them and see them pass.**
- [ ] **Step 5: commit.**

### PR 6 — Core: the local CA and HTTPS wiring (13.16b) — M

**Files:** create sites core `system/{x509,ca}.ts`, migration `019-sites-phase3.sql` (`sites_ca`, `sites_system_changes`, `native_services`, `site_shares`, `tunnel_secrets`), repos in `store/sqlite/sites.ts`, and types in `store/{types,memory}.ts`. Modify `router.ts` (certs and the HTTPS port), `view.ts` (URLs). Tests: `test/sites/{x509,ca,https-urls}.test.ts`, `test/store/sites-phase3.test.ts`.

**Interfaces:**
- Consumes PR 5's `setCerts`, `httpsPort`, `verifyChain`.
- Produces:
  - `createCa(now, subject): { rootPem: string; intermediatePem: string; intermediateKey: KeyObject; fingerprint: string }`, which keeps no root key;
  - `issueLeaf(ca: { intermediatePem; intermediateKey }, names: string[], now): { cert: string; key: string }`;
  - `siteCa(core): { ensure(): Promise<CaInfo>; current(): Promise<CaRuntime | null>; destroy(): Promise<void> }`;
  - `siteNames(site, changes): { router: string[]; test: string[] }`.

- [ ] **Step 1: write the failing tests.**
  - `x509.test.ts`, with Node's `X509Certificate`: the root is a CA and self-issued; the intermediate's `checkIssued(root)` holds and `verify(root.publicKey)` passes; the leaf's SANs equal the input; the validities are as §3.2.3.
  - `ca.test.ts`, through `verifyChain`:
    - a leaf for `shop.test` validates;
    - a leaf for `example.com`, and one for `bank.test.evil.com`, both signed by the real intermediate, fail;
    - `createCa`'s result holds no root private key (no property or closure keeps one: the test checks the returned object's keys and that the intermediate is the only `KeyObject`).
  - The store keeps the key only as ciphertext, and `destroy` deletes the row.
  - `https-urls.test.ts`: `Site.url` is `https://shop.test` with names, the CA and port 443; `https://shop.localhost:8443` with only the CA; Phase 2's URL with neither.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/core/test/sites/x509.test.ts packages/core/test/sites/ca.test.ts packages/core/test/sites/https-urls.test.ts packages/core/test/store/sites-phase3.test.ts`. Expected: FAIL.
- [ ] **Step 3: implement.**
- [ ] **Step 4: run them and see them pass.**
- [ ] **Step 5: commit.**

### PR 7 — Core: the system-change engine, elevation and `.test` names (13.16c) — L

**Files:** create sites core `system/{elevate,changes,names,hosts}.ts` and `handlers/system.ts`; modify `core/src/util/shell-quote.ts` (the two new quoting functions; lane amendment, additive). Tests: `test/sites/{elevate,quote,system-changes,hosts-block,test-names}.test.ts`. Add the manual checks for apply and undo of `.test` names on each OS.

**Interfaces:**
- Consumes PR 6's store repos and PR 5's `listenLoopbackDns`.
- Produces:
  - `planChange(kind, mode, env): ChangePlan`, `previewHash(plan): string`;
  - `runElevated(steps, { platform, prompt, run }): Promise<'done' | 'cancelled' | 'manual'>`, `renderScript(steps, platform): string`;
  - `powershellQuote(text: string): string` and `applescriptString(text: string): string`, in `core/src/util/shell-quote.ts` beside `shellQuote`, which POSIX scripts reuse;
  - `editHostsBlock(text: string, names: string[] | null, marker: string): string` (null removes the block);
  - `systemService(core): { list(); preview(kind, undo); apply(kind, hash, origin); undo(kind, hash, origin); check(kind) }`.

- [ ] **Step 1: write the failing tests.**
  - `quote.test.ts`: hostile values (`'`, `"`, `` ` ``, `$(x)`, `%PATH%`, `^`, a newline, NUL) are refused by the patterns, and the quoting functions round-trip safe values.
  - `elevate.test.ts`, with a faked `run`:
    - each OS renders one script;
    - osascript's -128 gives `cancelled`;
    - pkexec's 126 gives `cancelled`, and a missing pkexec or exit 127 gives `manual`;
    - the UAC cancel message gives `cancelled`;
    - contents travel as base64;
    - `replaceFile`'s script checks the hash and exits 3 on a mismatch.
  - `hosts-block.test.ts` (Review focus 2):
    - CRLF stays CRLF;
    - a file without a trailing newline;
    - an existing block is replaced in place;
    - a duplicated marker is refused (`changedOutside`);
    - removal leaves every other byte;
    - names outside `*.test` are refused.
  - `system-changes.test.ts`:
    - apply with a stale hash gives `PREVIEW_REQUIRED`;
    - a cancelled prompt writes no row and leaves `off`;
    - `verify` failing leaves `off` with `elevationFailed`;
    - undo removes only a file whose SHA-256 is still {brand}'s, and otherwise leaves it and reports `drifted`.
  - `test-names.test.ts`:
    - macOS gives `resolverFile`;
    - Linux with `/etc/resolv.conf` → `/run/systemd/resolve/stub-resolv.conf` gives `resolvedDropIn`;
    - Windows gives `hostsBlock` with main sites only;
    - the responder starts with the change on and stops on undo;
    - adding a main site under `hostsBlock` marks it "not in the hosts file" and prompts nothing.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/core/test/sites/elevate.test.ts packages/core/test/sites/quote.test.ts packages/core/test/sites/system-changes.test.ts packages/core/test/sites/hosts-block.test.ts packages/core/test/sites/test-names.test.ts`. Expected: FAIL.
- [ ] **Step 3: implement** per §3.2.1 and §3.2.2.
- [ ] **Step 4: run them and see them pass,** then drop the `13.16` list and preview `mockOnly` tags.
- [ ] **Step 5: commit.**

### PR 8 — Core: CA trust and ports (13.16d) — M

**Files:** create sites core `system/{trust,ports}.ts`. Tests: `test/sites/{trust,low-ports}.test.ts`. Add the manual checks: trust and undo per OS, a browser showing `https://shop.test` as secure, Firefox's NSS import on Linux, and ports 80/443.

**Interfaces:**
- Consumes PR 7's engine and PR 6's `siteCa`.
- Produces `trustPlan(mode, env, ca): ChangePlan` and `portsPlan(mode, env): ChangePlan | null` (null off Linux), plus `setLowPorts(on: boolean): Promise<void>` for the settings toggle with the busy-port probe.

- [ ] **Step 1: write the failing tests.**
  - The argv per OS and mode equal §3.2.3's table, and the Linux distro is picked by the tools present.
  - NSS databases found are listed and recorded; with no `certutil` the step is skipped and said.
  - Undo uses the recorded fingerprint and serial, not the current CA.
  - The weak-backend warning appears for `basic_text`.
  - Low ports: the drop-in's content; the previous value is recorded and restored; macOS refuses port 80 when the probe finds it busy (`portBusy`).
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/core/test/sites/trust.test.ts packages/core/test/sites/low-ports.test.ts`. Expected: FAIL.
- [ ] **Step 3: implement.**
- [ ] **Step 4: run them and see them pass,** then drop the remaining `13.16` tags.
- [ ] **Step 5: commit.**

### PR 9 — UI: System integration panel; main opens `.test` URLs (13.16e) — M

**Files:** sites app `components/SystemPanel.vue`, `SystemPreviewDialog.vue`, `stores/system.ts`, the header's second link, locale strings; `apps/desktop/src/main/dialog-options.ts` and its test; `sites-system.spec.ts`, `e2e/specs/sites-system.spec.ts`.

**Test ids:** `sites.system.open`, `sites.system.panel`, `sites.system.<kind>`, `.state`, `.preview`, `.apply`, `.undo`, `.check`, `sites.system.dialog`, `sites.system.dialog.step.<n>`, `sites.system.dialog.confirm`, `sites.system.manual.copy`, `sites.system.ports.toggle`, `sites.system.undoAll`, `sites.header.hostsMissing`.

- [ ] **Step 1: write the failing tests.**
  - Browser:
    - each row's preview shows the exact paths, contents and argv as text;
    - Turn on, then on;
    - Undo, then off;
    - the Linux manual path shows the script with Copy and Check;
    - `sites-shared` shows `https://shop.test` in the header;
    - keyboard walk; screenshots.
  - Main: the allow and refuse cases of §3.2.6.
- [ ] **Step 2: run them and see them fail.** Run the browser spec through the slot, and `pnpm test:unit apps/desktop/test/dialog-options.test.ts`. Expected: FAIL.
- [ ] **Step 3: implement.** The PR body asks for the coordinator's security review of the main change.
- [ ] **Step 4: run them and see them pass;** write the e2e spec, don't run it.
- [ ] **Step 5: commit.**

### PR 10 — Core: native services engine, Postgres and Mailpit (13.17a) — L

**Files:** create sites core `native/{service,supervise,config,postgres,mailpit,view}.ts`, `handlers/native.ts`; move `envLines` from `services/generate.ts` to `services/env-lines.ts`. Add Postgres and Mailpit entries to the manifest. Tests: `test/sites/{native-service,native-postgres,native-mailpit}.test.ts` (fake spawner and clock), and `test/sites/native.integration.test.ts` (real binaries, skipped when not installed; dev run only).

**Interfaces:**
- Consumes PR 3's `managedService`, PR 6's `native_services` repo, and the sites helpers `spawn.ts`, `identity.ts`, `logs.ts`, `machine.ts`, `ports.ts`.
- Produces:
  - `NativeKind = { kind; init(ctx): Argv[] | null; run(ctx): Argv; stop(ctx): Argv | null; config(ctx): { file: string; text: string } | null; env(ctx, site): EnvLine[] }`;
  - `nativeService(core): { list(); start(id, origin); stop(id); logs(id, tail); remove(id, data, typed, origin); ensureFor(site): Promise<void>; close(): Promise<void> }`.

- [ ] **Step 1: write the failing tests.**
  - Postgres:
    - `init` runs once on an empty folder;
    - the `pg_hba.conf` written has only the three loopback lines;
    - `run` binds `127.0.0.1` with the chosen port and an empty socket folder on Windows;
    - `stop` is `pg_ctl … -m fast`.
  - Mailpit binds both listeners to `127.0.0.1`, and the unread count comes from a loopback fake.
  - Supervision:
    - readiness waits for the port;
    - a crash restarts with backoff;
    - quit stops only what this session started;
    - a row with a matching identity is re-adopted, and a mismatch kills nothing;
    - starting a site whose `.env` has `DB_PORT=5432` starts `postgres-18` first;
    - `remove({ data: true })` without the typed id is refused.
  - Ports skip the base port's range and the router, HTTPS and DNS ports.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/core/test/sites/native-service.test.ts packages/core/test/sites/native-postgres.test.ts packages/core/test/sites/native-mailpit.test.ts`. Expected: FAIL.
- [ ] **Step 3: implement** per §3.3.
- [ ] **Step 4: run them and see them pass,** then drop `13.17`'s list tag.
- [ ] **Step 5: commit.**

### PR 11 — Core: MySQL, MariaDB and Redis (13.17b) — M

**Files:** sites core `native/{mysql,mariadb,redis}.ts`, manifest entries; tests `test/sites/native-{mysql,mariadb,redis}.test.ts`; manual checks per OS.

**Interfaces:** consumes PR 10's `NativeKind`; produces the three kinds.

- [ ] **Step 1: write the failing tests.**
  - MySQL's `my.cnf` has `bind-address=127.0.0.1` and `mysqlx=OFF`, and on Windows `named_pipe=OFF` and `shared_memory=OFF`; `init` uses `--initialize-insecure`; `stop` is `mysqladmin … shutdown` over TCP.
  - MariaDB's `init` per OS.
  - Valkey's config has `bind 127.0.0.1 -::1` and `protected-mode yes`.
  - `available` is false for MariaDB on darwin and Redis on darwin and win32, and the Services tab then offers the Compose kind.
  - A probe failing with `libaio.so.1` gives `missingLibrary` with `values.library`.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/core/test/sites/native-mysql.test.ts packages/core/test/sites/native-mariadb.test.ts packages/core/test/sites/native-redis.test.ts`. Expected: FAIL.
- [ ] **Step 3: implement,** pinning the entries as in PR 3.
- [ ] **Step 4: run them and see them pass.**
- [ ] **Step 5: commit.**

### PR 12 — UI: native services (13.17c) — M

**Files:** sites app `components/NativeServicesPanel.vue`, `NativeServiceRow.vue`, `stores/native.ts`, `SiteServices.vue` (the native rows), `AddServicesDialog.vue` (native or Compose), locale strings; `sites-native.spec.ts`, `e2e/specs/sites-native.spec.ts`.

**Test ids:** `sites.native.open`, `sites.native.panel`, `sites.native.<id>`, `.state`, `.install`, `.start`, `.stop`, `.logs`, `.openDatabase`, `.openMail`, `.unread`, `.env.copy`, `.remove`, `sites.native.remove.data`, `sites.native.remove.typed`, `sites.native.remove.confirm`, `sites.services.native.<id>`, `sites.services.add.native`.

- [ ] **Step 1: write the failing browser spec:**
  - Postgres runs, with Open in database pre-filling `postgres://postgres@127.0.0.1:5432`;
  - MySQL offers install, then start;
  - Redis on darwin says it isn't available natively and offers Compose;
  - Mailpit's unread count shows and Open mail opens the loopback URL;
  - removing data needs the typed id;
  - shop's Services tab lists `postgres-18` as used;
  - keyboard walk; screenshots.
- [ ] **Step 2: run it and see it fail** (through the slot).
- [ ] **Step 3: implement.**
- [ ] **Step 4: run it and see it pass;** write the e2e spec, don't run it.
- [ ] **Step 5: commit.**

### PR 13 — Egress: share listeners (13.18a) — M

**Files:** create `egress/src/share/{listener,key,address}.ts`; modify `router/{client,worker,proxy}.ts` to share the proxy core; tests `test/share-proxy.test.ts`, `test/private-address.test.ts`.

**Interfaces (produces):**
- `ShareRoute = { id: string; bind: string; target: number; key: string | null; proto: 'http' | 'https'; expiresAt: number }`.
- `LoopbackRouter.setShares(shares: ShareRoute[])`, and `onShare(listener: (event: { id: string; port: number } | { id: string; error: string }) => void)`.
- `isPrivateAddress(address: string): boolean`.

- [ ] **Step 1: write the failing tests** (Review focus 5), with real sockets:
  - no key gives 403;
  - a wrong key gives 403;
  - `?share-key=<key>` gives a 302 without the parameter and an HttpOnly cookie, and the next request with the cookie reaches the site with the cookie and parameter removed;
  - `Host: evil.example` is forwarded as is, to the one upstream only (a second listener on another port receives nothing);
  - absolute-form gives 400 and `CONNECT` 405;
  - `X-Forwarded-For` and `X_Forwarded_For` from the client are replaced;
  - a WebSocket without the cookie is refused;
  - binding `0.0.0.0`, `8.8.8.8` or `::` is refused, and `192.168.1.5`, `10.0.0.2` and `172.20.0.1` are accepted by `isPrivateAddress`;
  - an expired route closes its listener.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/egress/test/share-proxy.test.ts packages/egress/test/private-address.test.ts`. Expected: FAIL.
- [ ] **Step 3: implement.**
- [ ] **Step 4: run them and see them pass.**
- [ ] **Step 5: commit.**

### PR 14 — Core: shares, tokens and `trustProxies` (13.18b) — M

**Files:** create sites core `shares/{service,tools,tunnels,tokens}.ts`, `health/trust-proxies.ts`, `handlers/shares.ts`; modify `checks.ts` (the rung), `view.ts` (`Site.share`); add the cloudflared entries to the manifest. Tests: `test/sites/{shares,share-tools,tunnel-tokens,trust-proxies}.test.ts`. Manual checks: a LAN share opened from a phone through the QR code, and a Cloudflare quick tunnel opened from outside.

**Interfaces:**
- Consumes PR 13's `setShares` and `onShare`, PR 6's `site_shares` and `tunnel_secrets` repos, and PR 3's managed cloudflared.
- Produces `sharesService(core): { tools(); start(params, origin); stop(siteId); setToken(kind, token); close(); cleanOrphans() }` and `trustProxiesCheck(root): 'ok' | 'notTrusted' | 'unknown'`.

- [ ] **Step 1: write the failing tests** (Review focus 4), with a fake spawner and clock:
  - start without a running web process gives `INVALID_INPUT` `notSharable`;
  - start asks `requireApproval` `deploy`;
  - cloudflared's argv has `--protocol http2` and `--no-autoupdate`, and a URL line is parsed;
  - a non-matching URL within 30 s gives `urlNotFound`;
  - ngrok gets `NGROK_AUTHTOKEN` in its environment and never in argv, and its temp config disables `web_addr`;
  - without a token, `tokenMissing`;
  - each end path closes the listener, kills the group, revokes the rules and deletes the row: expiry (the fake clock passes the expiry with the "laptop asleep"), site stop, tool exit, address gone, core close;
  - `cleanOrphans` kills an identity match and drops a mismatch;
  - `setToken` stores ciphertext only, and no log line contains the token;
  - `trustProxies`: Laravel 11's `bootstrap/app.php` with `at: '*'` is `ok`, without the call is `notTrusted`, a `TrustProxies.php` with `$proxies = '*'` is `ok`, and a link file is `unknown`;
  - the rung is skipped while the URL is `http:` and no share is on.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/core/test/sites/shares.test.ts packages/core/test/sites/share-tools.test.ts packages/core/test/sites/tunnel-tokens.test.ts packages/core/test/sites/trust-proxies.test.ts`. Expected: FAIL.
- [ ] **Step 3: implement.** List ngrok's and Expose's documented hosts in the PR, and confirm Expose's token input (§3.4).
- [ ] **Step 4: run them and see them pass,** then drop the `13.18` tag.
- [ ] **Step 5: commit.**

### PR 15 — UI: Share dialog, QR, indicators, tokens (13.18c) — M

**Files:** sites app `components/ShareDialog.vue`, `ShareQr.vue` (`uqr`'s `encode`, drawn as `<rect>`s), `SharePill.vue`, `ShareTokens.vue`, `stores/shares.ts`, the sidebar and Home card badges, locale strings; `packages/app/package.json` (`uqr`, pinned); `sites-share.spec.ts`, `e2e/specs/sites-share.spec.ts`.

**Test ids:** `sites.header.share`, `sites.share.dialog`, `sites.share.kind.<kind>`, `sites.share.minutes`, `sites.share.requireKey`, `sites.share.address`, `sites.share.viteWarning`, `sites.share.start`, `sites.header.sharedPill`, `sites.share.url`, `sites.share.copy`, `sites.share.qr`, `sites.share.stop`, `sites.sidebar.shared.<siteId>`, `home.card.site.<siteId>.shared`, `sites.share.token.<kind>`, `sites.share.token.<kind>.save`, `sites.share.token.<kind>.clear`.

- [ ] **Step 1: write the failing browser spec:**
  - the dialog defaults to 60 minutes with the key on; turning the key off shows the warning;
  - shop with Vite shows `viteNotShared`;
  - LAN shows the address picker and, once on, a QR whose decoded text equals the URL (decoded in the test with the same library);
  - `sites-shared` shows the pill with minutes left, the sidebar badge and the Home badge;
  - Stop ends it;
  - a token field saves, clears, and never shows the token again;
  - keyboard walk; screenshots.
- [ ] **Step 2: run it and see it fail** (through the slot).
- [ ] **Step 3: implement.** Add `uqr` at a version at least 48 h old by editing `package.json` and running `pnpm install`, then `pnpm licenses:check`.
- [ ] **Step 4: run it and see it pass;** write the e2e spec, don't run it.
- [ ] **Step 5: commit.**

### PR 16 — Core: parity (13.21a) — M

**Files:** create `packages/core/src/servers/{env-keys,environment-targets}.ts`, sites core `parity.ts` and `handlers/parity.ts`; modify `applets/deploy/env.ts` (import from the new place), `applets/deploy/service.ts` (register the resolver), and move `deploy/runner/env-keys.awk` (lane amendment: move and registration only). Tests: `test/servers/environment-targets.test.ts`, `test/sites/parity.test.ts`; deploy's existing env tests stay green unchanged.

**Interfaces:**
- Produces:
  - `readEnvKeys(session, file, signal?)` at its new path, same signature;
  - `registerEnvironmentTargets(resolver): () => void` and `resolveEnvironmentTarget(q): Promise<EnvironmentTarget | null>`;
  - `siteParity(core): { compare(params, origin, signal): Promise<SiteParity> }`.
- Consumes `probeServer` and `ServersService.open`.

- [ ] **Step 1: write the failing tests** (Review focus 7):
  - with a fake session, keys present in only one side, empty on one side, and both are reported, sorted by name;
  - local `.env` values like `sk_live_DISTINCT` and `hunter2-DISTINCT` appear nowhere in the JSON result, the captured core log or an error message;
  - no server gives `noServer`; no deploy recipe gives `noDeployRecipe` with PHP still compared;
  - an SSH failure gives `serverUnreachable`;
  - PHP 8.4.3 against 8.3 gives `minor`;
  - the extensions diff lists only differences;
  - the registry returns null with no resolver, and deploy's resolver gives `<path>/shared/.env` for releases.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/core/test/servers/environment-targets.test.ts packages/core/test/sites/parity.test.ts packages/core/test/deploy`. Expected: the new cases FAIL; deploy's pass.
- [ ] **Step 3: implement.**
- [ ] **Step 4: run them and see them pass,** then drop the `13.21` tag.
- [ ] **Step 5: commit.**

### PR 17 — UI: parity view and `sites.compareEnvironment` (13.21b) — S

**Files:** sites app `components/ParityView.vue`, `stores/parity.ts`, `composables/handoffs.ts` (register `sites.compareEnvironment`), the header menu entry, locale strings; `sites-parity.spec.ts`, `e2e/specs/sites-parity.spec.ts`.

**Test ids:** `sites.header.compare`, `sites.parity.view`, `sites.parity.environment`, `sites.parity.env.<key>`, `sites.parity.php`, `sites.parity.extensions`, `sites.parity.refresh`, `sites.parity.problem`.

- [ ] **Step 1: write the failing browser spec:**
  - a `sites.compareEnvironment` link for shop's `production` opens the view;
  - two keys missing on the server are marked;
  - the PHP minor difference shows;
  - `noServer` shows its plain message;
  - no value is ever on screen (the mock carries none);
  - keyboard walk; screenshots.
- [ ] **Step 2: run it and see it fail** (through the slot).
- [ ] **Step 3: implement.**
- [ ] **Step 4: run it and see it pass;** write the e2e spec, don't run it.
- [ ] **Step 5: commit.**

### PR 18 — Core and egress: idle-suspend, adopt worktrees, `prepareEnv` (13.22a) — M

**Files:** `egress/src/router/{proxy,client,worker}.ts` (activity, wake, parking); sites core `idle.ts`, `branches/adopt.ts`, `tasks.ts` (`task-env`), `branches/site-plan.ts` (skip steps for adopted), `handlers/branches.ts`. Tests: `packages/egress/test/router-wake.test.ts`, `test/sites/{idle,adopt,prepare-env}.test.ts`.

**Interfaces (produces):**
- `RouterRoute.wake?: boolean`; worker → core `{ type: 'activity'; hosts: string[] }` and `{ type: 'wake'; host: string }`.
- `idleWatch(deps): { touch(hosts: string[]): void; wake(host: string): Promise<void>; stop(): void }`.
- `listWorktrees(projectId)` and `adoptWorktree(projectId, path)`.

- [ ] **Step 1: write the failing tests.**
  - Egress: a request to a wake route posts `wake` and is held; when the route gets a port the request is proxied; after 30 s it gets the starting page; a 33rd parked request gets 503.
  - Idle:
    - past the limit with no activity, the site stops with `suspended: true`;
    - a share, a branch run or a fix task prevents it;
    - a wake whose recipe needs approval doesn't start and serves `stopped`;
    - `idleMinutes: 0` never suspends.
  - Adopt:
    - only a path git lists is accepted (a sibling folder is refused);
    - the record has `worktreeOwner: 'user'`;
    - remove's plan skips `worktree` and `database` with `notCreatedHere`;
    - reset is refused.
  - `prepareEnv`: copies and runs `key:generate` once; with an existing `.env`, it copies nothing and runs nothing.
- [ ] **Step 2: run them and see them fail.** Run: `pnpm test:unit packages/egress/test/router-wake.test.ts packages/core/test/sites/idle.test.ts packages/core/test/sites/adopt.test.ts packages/core/test/sites/prepare-env.test.ts`. Expected: FAIL.
- [ ] **Step 3: implement.**
- [ ] **Step 4: run them and see them pass,** then drop the `13.22` tag.
- [ ] **Step 5: commit.**

### PR 19 — UI: simple mode, idle setting, adopt worktrees (13.22b) — M

**Files:** sites app `components/SimpleSiteView.vue`, `SiteView.vue` (switch on `sites.simpleMode`), `composables/prepare.ts` (runs the ladder's actions in order), the sidebar's "Worktrees not running here" section, the suspended state in the header, locale strings; `sites-simple.spec.ts`, `e2e/specs/sites-simple.spec.ts`.

**Test ids:** `sites.simple.start`, `sites.simple.url`, `sites.simple.problem`, `sites.simple.fix`, `sites.simple.details`, `sites.header.suspended`, `sites.worktrees`, `sites.worktree.<slug>.adopt`.

- [ ] **Step 1: write the failing browser spec:**
  - with simple mode on, blog (no PHP, no `vendor`) shows one sentence and one action, and Start walks install, `composerInstall`, `prepareEnv`, then starts, each with its approval;
  - Details shows the full ladder;
  - a suspended site's header says it wakes on the next visit;
  - the worktree section adopts one and it appears under shop;
  - keyboard walk; screenshots.
- [ ] **Step 2: run it and see it fail** (through the slot).
- [ ] **Step 3: implement.**
- [ ] **Step 4: run it and see it pass;** write the e2e spec, don't run it.
- [ ] **Step 5: commit.**

## 7. Questions for the maintainer (the build uses the default unless you say otherwise)

| # | Question | Recommended default | Main alternative |
|---|---|---|---|
| Q1 | How is HTTPS served? | The Phase 2 router terminates TLS with leaf certificates the core issues; no Caddy download | Caddy as a managed runtime replacing the router for HTTPS (the design's choice): a second proxy, its admin API and its supervision. If chosen, PR 3 pins Caddy and PR 6 starts it in place of the router's TLS listener |
| Q2 | Where does managed PHP come from? | static-php-cli `common` builds from `dl.static-php.dev` on all three OSes: static, no Visual C++ runtime needed on Windows | windows.php.net's official builds on Windows (current, with SHA-256 files, but they need the Visual C++ runtime installed) |
| Q3 | What is the trust root for downloads? | The pinned manifest in the signed app: exact size and SHA-256 per file, cross-checked at pin time with upstream checksums and signatures; updates come with {brand} releases; no runtime "latest" lookups | Fetch upstream checksum files at install time (more hosts, and no help where upstream publishes none) |
| Q4 | "Signed on Windows" | Verify the pinned hash everywhere, plus the Authenticode signer where upstream signs (Node, cloudflared); no re-signing | Re-host {brand}-signed copies on the repository's releases (signing pipeline, hosting, and no CI yet) |
| Q5 | Where does macOS trust the local CA? | The login keychain's user trust: no admin, one macOS password dialog, this user only | The System keychain (the design's choice): admin, all users |
| Q6 | What can the local CA issue for? | `test` and `localhost` (critical name constraints), so HTTPS also works on `*.localhost` names with no DNS change | `test` only |
| Q7 | `.test` names on Windows | A hosts-file block listing main sites only (a UAC prompt when a main site is added or renamed); branch sites keep `*.localhost` | An NRPT rule sending `.test` to a responder on `127.0.0.1:53` (one prompt ever; needs a spike, and port 53 may be taken) |
| Q8 | Ports 80 and 443 on Linux | A sysctl drop-in setting `ip_unprivileged_port_start` to 80 (system-wide, said in the preview, undone exactly) | An nftables rule redirecting loopback 80/443 to the router's ports (narrower, but a firewall change and less portable) |
| Q9 | Native services with no upstream build (Redis on macOS and Windows, MariaDB on macOS) | Fall back to Phase 2's Compose services, and say why | Garnet (MIT, Redis-compatible, every OS) for Redis; or {brand}-built binaries |
| Q10 | Native services' credentials | None: loopback only, as Phase 2's generated services (Q3 there); the `.env` lines carry an empty password | A random password per instance, kept as a secret, which then has to reach the user's `.env` somehow |
| Q11 | How does Mailpit open? | Its own web UI in the system browser on its loopback URL, with the unread count on the card | An in-app mail list through Mailpit's API |
| Q12 | Share protection and expiry | A share key required by default (one click to turn off for webhooks); expiry 15, 60, 240 or 480 minutes, default 60 | No key; or no fixed maximum |
| Q13 | Tunnel tools | cloudflared managed (or the user's own); ngrok and Expose only as the user's own installs | Download ngrok's agent too (its licence is proprietary) |
| Q14 | The risk class of a share | `deploy` (confirm on `local`) | `provision` |
| Q15 | `key:generate` in `prepareEnv` | Allowed only on a `.env` that the same action just created from `.env.example` | Never: the rung keeps naming the command with Copy |
| Q16 | Idle-suspend default | Off (`sites.idleMinutes` 0) | 30 minutes |
| Q17 | "Run with Sail" (moved here by Phase 2's Q2) | Drop it: managed runtimes and native services cover the need | A later WP |

## 8. Requirement coverage

| Requirement | Design | PRs |
|---|---|---|
| SITES-15 managed runtimes | §3.1 | 1, 2, 3, 4 |
| SITES-16 `.test` and HTTPS | §3.2 | 1, 5, 6, 7, 8, 9 |
| SITES-17 native services | §3.3 | 1, 10, 11, 12 |
| SITES-18 sharing | §3.4 | 1, 13, 14, 15 |
| SITES-19 database clone and seed snapshots | §3.7 (needs a spec) | — |
| SITES-20 request inspector | §3.7 (needs a spec) | — |
| SITES-21 parity with servers | §3.5 | 1, 16, 17 |
| SITES-22 simple mode, idle-suspend, adopting worktrees | §3.6 | 1, 18, 19 |

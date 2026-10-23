# `deploy` Phase 3: provisioning — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Write each task's tests first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Superset task ROB-188, plan only. No code until the coordinator approves it.

**Goal:** `deploy` Phase 3 (design §2.3, §3.14, §6's Phase 3 table, 15.17 to 15.20). It turns a fresh Ubuntu 24.04 or 26.04 LTS server, reached over SSH as root or a passwordless-sudo user, into a deploy-ready one:
- a deploy user with keys, and SSH hardened, without ever locking the user out;
- base packages, swap, time sync, the firewall, nginx, PHP, Composer, Node, an optional database and Redis, Supervisor, certbot, unattended upgrades and fail2ban;
- idempotent: a re-run checks before it applies, so it adds a PHP version, repairs a server, or adopts one set up by hand.

**Architecture:**
- **No second engine.** Every module is one or more Phase 2 change sets (files, argv commands, packages), applied by Phase 2 jobs (detached, streamed, re-attachable, server-locked, reverted on failure). Modules that PHP, services and the firewall already cover plan those areas' own requests.
- **A provisioning run** is a list of change sets planned together, shown together, approved once at the `provision` rung, then applied one job at a time by a small core driver. Before each job, the driver plans that change set again and runs it only if it is identical to the one approved (§3.3).
- **SSH changes get the firewall's guard.** A change to sshd arms a timed revert before the reload. Only fresh sessions, for every login the user keeps, cancel it (§3.5).
- **Contract:** one additive PR first, 2.31.0 (the next free minor: `dev` is at 2.30.0). It carries the mock and the contract cases too, as Phase 2's PR 1 did.

**Tech stack:** as Phase 2. TypeScript, zod 4, Vue 3 with the `Common*` wrappers, Vitest. On the server: bash, coreutils, util-linux, apt, systemd, OpenSSH, and the tools each module installs. A Multipass VM harness for the parts that need systemd, sshd and ufw. No new npm dependency.

**Spec and inputs:**
- `docs/superpowers/specs/2026-10-20-deploy-applet-design.md`, especially §2.3, §3.6, §3.11, §3.13, §3.14, §5, §6, §7 and the coordinator notes at its end;
- `.superpowers/plans/2026-10-23-deploy-phase-2.md` (the engine, the guard, the privilege rules);
- every review section of `briefs/deploy-phase2-plan.md`. Their rules hold here too, and §4 below maps each one.

## Global constraints

- **Writing names:** never the product name or an applet's display name. Code uses `@suite/brand`. Text writes `{brand}` and `{applet.deploy}`. Every user-facing string goes in the owning feature's `locales/en.json`.
- **UI:** `Common*` wrappers only, a `data-testid` on every interactive element, and Phase 1 and 2 test ids unchanged.
- **Contracts are frozen** in feature branches. Everything in §5 lands in PR 1 first.
- **Remote commands:**
  - every value the core inserts into a remote script goes through `shellQuote`, inside a named builder;
  - every privileged command is an argv array from the engine's allow-list, in the exact shape §3.2 gives, run as `sudo -n -- <argv>` or as it is for root;
  - never `bash`, `sh` or `env` as a program, and never a shell string under sudo.
- **Files:** every file provisioning writes is a managed file, `root:root` 0644 (or 0755 for a folder), with the managed header and drift. Nothing is ever written into a user's home as root.
- **Secrets:**
  - no method takes a password, and no record stores one;
  - no private key is read: not the server's host keys, the deploy key, certbot's keys, or any login's;
  - only public keys are read and written.
- **No field name matches `SECRET_NAME_PATTERN`** (`pass…`, `secret`, `token`, `private key`, `credential`). So it's `rootLogin`, never `passwordLogin`. A test checks every `deploy.provision.*` params schema.
- **Network:** no new host for {brand} itself. Each plan lists the hosts the *server* will reach.
- **Checks:**
  - workers run only the test files they write or change, and lint only their changed files;
  - e2e specs are written, never run, in a feature branch;
  - the Docker integration tests run only in the dev run;
  - the VM tests (`test/vm/`) are written, and run only on a machine with Multipass.
- **Each PR before it opens:** the `designing-solid-dry` and `reviewing-for-security` skills on its diff, §4's rows answered with file:line, and a Conventional Commits title listing the requirement ids.

## Review focus

The seven inputs most likely to bite a user that no task's happy path exercises. Each has a test in the PR that owns it.

1. **A cloud image whose `/etc/ssh/sshd_config.d/50-cloud-init.conf` says `PasswordAuthentication yes`.** sshd uses the first value it reads, so a drop-in named `<exe>-….conf` (letters sort after digits) would lose, and the server would keep password login while {brand} says it's off. The hardening drop-in is `00-<exe>-hardening.conf`, and the job checks the effective values with `sshd -T` before it reloads. Owner: PR 5, `ssh.test.ts`; PR 9, the VM's cloud-init sets `ssh_pwauth: true`.
2. **A Server record that logs in as root with a password, or with `auth: 'auto'` that falls back to one.**
   - An explicit `password` or `keyboardInteractive` record is refused (`keyLoginRequired`) before planning.
   - For `auto`, the fresh-session proof after the reload fails, and the timed revert restores sshd within 120 s. Nobody is locked out.

   Owner: PR 3, `sshd-guard.test.ts`; PR 5.
3. **The laptop sleeps during the `ssh` module's guard.** The revert fires on the server. Re-attaching shows the module `reverted`, the run `failed`, and the next plan includes `ssh` again. Owner: PR 3 and PR 4, `run.test.ts`.
4. **The app, running as the deploy user, replaces `~deploy/.ssh` with a link to `/etc/sudoers.d`, then someone re-runs provisioning.** Keys live in root-owned `/etc/ssh/<exe>-keys/<user>`, which sshd reads through a drop-in. Root writes nothing under a home. Owner: PR 5, `user.test.ts`.
5. **A teammate installs or edits something between two modules.** The driver re-plans each module just before it runs. A change set that differs from the approved one stops the run, with that module and the rest untouched (`changedSincePlan`). One that is now `done` is skipped. Owner: PR 4, `run.test.ts`.
6. **A hostile or truncated Composer installer.** The installer's SHA-384 must equal `composer.github.io/installer.sig`, or nothing is installed. The files are staged in a root-owned 0700 folder, never in a home. Owner: PR 6, `composer.test.ts`.
7. **A hand-built server whose `deploy` user is in the `sudo` group, or whose `/var/www` already holds sites.** The user is adopted with the warning `deployUserSudo`. Only `/var/www`'s own owner changes, never its contents. Owner: PR 5.

---

## 1. C4 re-check of the design against `dev` (85bfa3e2, 2.30.0)

### 1.1 What `dev` has that provisioning builds on

| Item | On `dev` | Where |
|---|---|---|
| Change sets: files, argv commands, packages; hash, preview, apply once | yes | `core/.../deploy/changes/plan.ts` |
| A change set lives 15 minutes in core memory | yes (`PREVIEW_TTL_MS`) | `plan.ts:381`. A provisioning run takes longer than that (§3.3) |
| One session and one probe per change set | yes: `plan()` opens a session, probes, reads, renders | `plan.ts:294-301`. Fifteen change sets would mean fifteen connections and probes |
| Programs a change set may run | nginx, `php-fpm*`, supervisorctl, systemctl, ln, rm, install, certbot, ufw, update-alternatives; apt only through `packages` | `changes/script.ts:53-66`. No useradd, timedatectl, fallocate, mkswap, sshd, curl or php |
| Managed files | `root:root`, 0644 or 0755, at `MANAGED_PATH_PATTERNS`, basename starting with `<exe>-` | `contracts/.../deploy/server.ts:152-158`; `changes/templates.ts:67-68`; `script.ts:161` |
| Header comment | `;` for PHP-FPM and Supervisor, else `#` | `changes/header.ts:43-44` |
| The timed revert and fresh-session proof | firewall only: the revert restores ufw's files; the proof opens one login | `changes/apply.sh:333-460`; `jobs/jobs.ts:342-352` (`open: () => deps.open(job.serverId, origin)`) |
| Opening a Server as another user | **no** | `servers/service.ts:42`: `open(serverId, origin, signal?, applet?)` |
| Firewall `apply` and `enable` | two separate requests | `areas/firewall.ts:216-219`. On a fresh server, `enable` can't be planned before the rules exist: the guard sees no SSH rule and refuses `firewallLockout` |
| OS the probe supports | Ubuntu 24.04 or Debian 12 | `servers/probe.ts:192-194`; `plan.ts:301` says so. **No 26.04** |
| Environment links for change sets | only to the exact Server record | `changes/environments.ts:34-37` |
| Change-request areas | site, tls, php, service, workers, cron, firewall, keepLive | `contracts/.../deploy/changes.ts:39-66`. No `provision` |
| Timeline kinds | … `serverChange` | `contracts/src/timeline.ts:11-24`. No `provision` |
| `deploy.openServer { serverId, jobId? }` | yes | `contracts/src/handoffs.ts:248` |
| `provision` rungs | local, development, testing `confirm`; staging `confirm`; production `typed` | `contracts/src/protection.ts:30-70`, as the design's §3.6 table says |
| Store migrations | up to `017-review-phase2.sql` | PR 4's migration takes the next free number at merge |
| `test/vm/`, `pnpm test:vm:*` | **no** | `test/` holds `contract`, `egress`, `env`, `fake-github`, `fixtures` |

### 1.2 What the design gets wrong, or leaves open, against a real server

1. **"Applied only after a fresh session as the new user has succeeded"** (§3.14, `ssh`) is necessary but not enough.
   - A session *before* the change can't show that the hardened config still lets every kept login in: a root password login, a `Match` block, or cloud-init's `50-cloud-init.conf` (review focus 1 and 2).
   - Provisioning applies the firewall's rule to sshd as well: arm a timed revert, reload, and cancel the revert only from fresh sessions for every login that stays (§3.5).
   - The `user` module, which first lets the deploy user in, is guarded the same way. So "a fresh session as the new user" is proven by the guard, before `ssh` runs.
2. **"Authorise the public key of the key the Server record uses"** (§3.14, `user`). The core can't always tell which key that is:
   - with `agent` and `auto`, ssh2 doesn't report which identity succeeded;
   - with `password`, there is none.

   The profile lists the public keys to authorise instead (§3.4, Q3):
   - offered from the provisioning login's own `~/.ssh/authorized_keys` (lines without options);
   - or pasted.

   The guard then proves this machine logs in as the deploy user with them.
3. **"Afterwards {applet.deploy} offers to switch the Server record to the deploy user"** (§3.14) conflicts with D8 and D15.
   - A deploy user without sudo can't manage the server, because every change set refuses `sudoRequired`.
   - With passwordless sudo, every change set warns `appUserSudo`: a bug in the app becomes root.

   The default keeps two logins (Q1):
   - the provisioning login (root by key, or the image's sudo user) for server changes;
   - a second Server record for the deploy user, which the environments link to.

   Change sets accept an environment linked to a record of the **same machine** (same host, port and jump hosts; §3.6).
4. **`PermitRootLogin prohibit-password`** (§3.14) against the brief's "no root login". Default `prohibit-password` (root by key only), because most fresh VPSs give only root. `rootLogin: 'no'` is offered when the provisioning login isn't root, and refused otherwise (`rootLoginInUse`) (Q2).
5. **Drop-in order.** sshd keeps the first value it reads, and Ubuntu's `sshd_config` includes `sshd_config.d/*.conf` first. A cloud image's `50-cloud-init.conf` beats any name starting with a letter. The drop-ins are `00-<exe>-keys.conf` and `00-<exe>-hardening.conf`. The managed-name rule (basename starts with `<exe>-`) gains this one exception, for that folder only.
6. **"Stored on the server as `/etc/<exe>/provision.json`"** (§3.14). A managed file's first line is its `#` header, so the file isn't JSON any more. It is `/etc/<exe>/provision.conf`: the header line, then the profile as one JSON object (Q12).
7. **"The plan shows every module's script text"** (§3.14). On `dev`, server changes are change sets, so the plan shows their file diffs, argv and packages: exactly what runs, plus the engine's fixed library. There is no per-module script.
8. **"Runs detached like a deploy"** (§3.14). Each module's job runs detached on the server. The core starts the next module, because the guarded modules need the core and every module is planned again just before it runs.
   - A closed laptop finishes the current module, and the run then waits.
   - Re-attaching continues with the next module.
   - Every module leaves the server in a valid state, so a stop between two modules is safe (Q10).
9. **Composer "from getcomposer.org, verified against its published signature".** The engine has no `curl` or `php` program, and a job's run folder (in the SSH user's home) is the wrong place for root to write a download.
   - Downloads go to root-owned `/var/lib/<exe>/provision/` (0700).
   - The installer's SHA-384 is checked against `composer.github.io/installer.sig` with a fixed `php -r` line, the method Composer documents.
   - `curl` and `php` are allowed in those exact shapes only (§3.2).
   - Ubuntu's own `composer` package isn't an option: its `php-*` dependencies resolve through the ondrej PPA's newest PHP, which would install another version (Q4).
10. **Node "Ubuntu or NodeSource".** Ubuntu 24.04's archive has Node 18, which reached end of life in April 2025 and is below what current Vite needs (20.19). NodeSource is the default (Q5).
    - Its signing key is bundled, with its fingerprint pinned in a test, and written inline into a deb822 `.sources` file (`Signed-By:`).
    - The engine runs `packages` before `files`, so the source file is its own change set, before the packages.
11. **The firewall on a fresh server.** `apply` and `enable` are separate on `dev` (§1.1). PR 1 adds `enable?: true` to `apply`, so one guarded change set adds the rules and turns ufw on.
    - When ufw isn't installed yet at plan time (minimal images), the firewall module plans from an empty, inactive ufw.
    - The run plans it again once `base` has installed ufw, and that plan must be identical (§3.3).
12. **Swap.** An `/etc/fstab` line would edit a file {brand} doesn't manage. Swap is a managed oneshot unit `/etc/systemd/system/<exe>-swap.service` that runs `swapon` on `/var/lib/<exe>/swapfile`.
    - It is added only when the server has no swap.
    - It is never resized or removed, and is refused on btrfs (`swapUnsupported`) (Q7).
13. **Unattended upgrades.** Debian's `/etc/apt/apt.conf.d/20auto-upgrades` belongs to the package. {brand}'s `/etc/apt/apt.conf.d/<exe>-auto-upgrades` sorts after it, so its values win. The file is apt's syntax, so the header uses `//`.
    - It also adds the ondrej PPA's and NodeSource's origins to `Unattended-Upgrade::Origins-Pattern`. Without that, PHP from the PPA never gets a security fix by itself (Q11).
14. **26.04.** Phase 2's probe accepts Ubuntu 24.04 and Debian 12 only. Provisioning needs 26.04 (D11), so the probe accepts it. That also opens Phase 2's areas on 26.04.
    - The VM harness checks both releases.
    - If the ondrej PPA has no build for 26.04, the PHP module refuses `phpUnavailable` and names the release (Q8).
15. **"Adopt existing checkout" (D18)** waits (§3.9, Q9).
16. **15.19's "and mock".** As in Phase 2, the mock and the contract cases move into the contract PR (15.17), so the UI starts right after it.

### 1.3 Edits the coordinator applies to the spec files

Section numbers are the deploy design's unless named otherwise.

1. **§2.3:** add the requirement table:

   | Id | Requirement |
   |---|---|
   | DEPLOY-31 | Provisioning checks its preconditions first: Ubuntu 24.04 or 26.04 LTS, systemd, apt, root or passwordless sudo, and a key login. Each failure says how to fix it. |
   | DEPLOY-32 | A profile (PHP versions, database, Redis, Node, the deploy user and its keys, root login, swap, timezone, unattended upgrades, fail2ban) is stored on the server without secrets and fills the form on the next run. |
   | DEPLOY-33 | The plan lists every module with what it found, and its exact change sets. One `provision` approval covers the plan's hash. Each change set runs only if planning it again just before gives the same operations. |
   | DEPLOY-34 | SSH hardening: a deploy user with keys, password and keyboard-interactive login off, and root by key only (or off). Every sshd change arms a timed revert, cancelled only by fresh sessions for every login the user keeps. |
   | DEPLOY-35 | Base packages, swap, time sync, the firewall (with Phase 2's guard), nginx, PHP, Composer (a verified installer), Node, the database, Redis, Supervisor, certbot, unattended upgrades and fail2ban: each checked before it applies. A re-run on a provisioned server changes nothing. |
   | DEPLOY-36 | A run is detached per module and re-attachable, can be cancelled, and is recorded: history on the Server page, notifications, and the timeline when started from a Project. |
   | DEPLOY-37 | Provisioning never stores or sends a password, never reads a private key, never removes anything, and never changes what the profile doesn't name. |

2. **§2.3:** replace "Adopting an existing checkout into the `releases` layout moves here from Phase 2 (D18)." with "Adopting an existing checkout waits (D24): the `script` strategy already deploys one in place."
3. **§3.9:** add the row "Provisioning runs | App store, table `provision_runs` | Local history, re-attach", and the timeline kind `provision` (`ProvisionTimelineData`, this plan's §5.4).
4. **§3.10:** `deploy.openServer { serverId, jobId?, provisionId? }`.
5. **§3.11:** "Phase 3 adds `getcomposer.org` and `composer.github.io` (the installer and its signature), `deb.nodesource.com` when the profile picks NodeSource, the Ubuntu archive and security mirrors, and the ondrej PPA's hosts (`ppa.launchpadcontent.net`, `api.launchpad.net`)."
6. **§3.13, Privilege:** add "Provisioning keeps two logins (D20): the provisioning login for server changes, and a deploy user without sudo for deploys. A change set accepts a Project environment linked to any Server record of the same machine (same host, port and jump hosts)."
7. **§3.14:** replace the section with this plan's §3.1–§3.8, in short:
   - the preconditions, and the profile at `/etc/<exe>/provision.conf`;
   - the module table (§3.4), each module a change set;
   - the run: one approval, then one job per change set, each planned again and run only if identical;
   - SSH: `00-<exe>-keys.conf` and `00-<exe>-hardening.conf`, keys in `/etc/ssh/<exe>-keys/<user>`, and the sshd guard;
   - "Afterwards, {applet.deploy} offers to save a Server record for the deploy user and to link environments to it."
8. **§4.1 and §4.3:**
   - the Server page gains a **Provision** tab (`deploy.server.tabs.provision`);
   - Overview offers **Provision this server** when the server has no profile;
   - the test ids of this plan's PRs 7 and 8.
9. **§5:** "Provisioning's read scripts run against `server-lab` in the integration tests. Applying runs only on the VM harness (`test/vm/`, Multipass, Ubuntu 24.04 and 26.04): `pnpm test:vm:up`, `pnpm test:vm`, `pnpm test:vm:down`."
10. **§6, Phase 3 table:**
    - 15.17 carries 15.19's mock and contract cases;
    - 15.18 is PRs 2–6, 15.19 is PRs 7–8, and 15.20 is PR 9.
11. **§7:** add D20–D24 from this plan's §7 answers (Q1, Q2, Q3, Q10, Q9).
12. **02-contracts §5:** a §5.ah note for 2.31.0, which the coordinator writes once PR 1 is open (§5.ag is review Phase 2's).

## 2. Builder's choices

1. **The contract PR carries the mock and the contract cases.** Each case for a core that isn't built yet is `mockOnly: '<PR>'`. The core PR that builds it drops the tag.
2. **Provisioning only adds.** A smaller profile removes nothing: removing a PHP version or a service stays an explicit Server-page change set at its own rung. No `apt-get upgrade`, no reboot (Q11).
3. **One area, `provision`, holds the new steps** (base, user, ssh, swap, time, nginx, composer, nodeSource, node, supervisor, certbot, unattendedUpgrades, fail2ban, profile). PHP, the database, Redis and the firewall plan Phase 2's own requests (`php install`, `php cliDefault`, `service install`, `firewall apply`).
4. **Package lists are always the whole set, never only what's missing,** as Phase 2's areas do. A module whose check finds everything in place plans nothing (`done`). Plans therefore don't depend on which earlier module installed a shared package.
5. **The engine gains a `planWith`** (session, probe, privilege) that plans a change set over an open session without registering a preview. `plan()` keeps its behaviour and calls it. The provisioner plans every change set over one session and one probe, then registers one preview for the whole plan.
6. **The sshd guard is a second kind of the existing `JobGuard`.** Its revert restores the job's own file backups and reloads sshd. `jobs/guard.ts`'s confirm script and its retry spacing are reused unchanged.
7. **`servers.open` gains `{ user, keysOnly: true }`.** It opens the same record (same jump hosts and host keys) as another user on the last hop, with agent and key methods only. No stored password is ever offered for the deploy user. This is a shared-core lane amendment.
8. **`isSameMachine(a, b)`** is a pure function in `contracts/src/servers.ts`: same host (case-insensitive), port, and jump host chain (host, port, user). The core uses it for environment links, and the UI for "use web-1 for server changes".
9. **The deploy user's Server record** is created by the renderer through the existing `servers.create`, with the provisioning record's fields and the deploy user. No new method. A stored key passphrase is asked again on first use, through the existing prompt.
10. **No e2e applies provisioning.** The e2e spec plans on `server-lab`, a container without systemd, and checks that it is refused with its fix. Applying is covered by the VM harness and the manual checks.

## 3. Design

### 3.1 Preconditions and the profile (DEPLOY-31, DEPLOY-32)

**`deploy.provision.check { serverId }`** runs one read-only script, framed by a random marker like the probe, with every field length-capped. It answers:

- **Preconditions,** each `{ id, status: 'ok' | 'fail', detail, hint }`:

  | Id | Ok when | Hint on failure |
  |---|---|---|
  | `os` | `/etc/os-release` is Ubuntu 24.04 or 26.04 | "Provisioning needs Ubuntu 24.04 or 26.04 LTS" (`unsupportedOs`) |
  | `systemd` | `/run/systemd/system` exists | `noSystemd` |
  | `apt` | `apt-get` and `dpkg-query` exist | `noApt` |
  | `privilege` | the probe says `root` or `sudo` | Phase 2's `sudoRequired` hint |
  | `login` | the Server record's `auth` isn't `password` or `keyboardInteractive` | "Password login turns off. Log in with a key first" (`keyLoginRequired`) |

- **The login's keys:** each line of the provisioning login's `~/.ssh/authorized_keys` (up to 64 KiB), parsed in the core:
  - type from an allow-list (`ssh-ed25519`, `ecdsa-sha2-nistp256/384/521`, `sk-ssh-ed25519@openssh.com`, `sk-ecdsa-sha2-nistp256@openssh.com`, `ssh-rsa` of at least 2,048 bits), strict base64, and an optional comment;
  - each with its SHA-256 fingerprint, computed in the core;
  - a line with options (`from=`, `command=`…) is listed as not offered, because copying it without its options would widen it.
- **The profile last applied:** `/etc/<exe>/provision.conf`, the header stripped and the JSON parsed with `ProvisionProfileSchema.safeParse`. When it is invalid, the field is null and a warning says so.
- **Facts:** memory, existing swap, the root filesystem type, the timezone, NTP, installed PHP versions and services (from the probe), `$SSH_CONNECTION` and the sshd port.
- **A suggested profile** (§5.1's defaults, with the PHP versions the linked environments' recipes name).

**The profile** (`ProvisionProfile`, §5.1) is what the user edits. It holds no secret.
- The deploy user's name is checked against `UNIX_NAME` and a reserved list: root, nobody, `www-data`, and the Debian system accounts.
- An existing user with uid below 1000 is refused (`deployUserSystem`).
- The keys are public keys only: 1–20 lines in the strict format above, with no options.
- The timezone matches `^[A-Za-z_]+(?:/[A-Za-z0-9_+-]+){0,2}$`, and the plan checks that `/usr/share/zoneinfo/<tz>` exists on the server (`timezoneUnknown`).

The `profile` step writes the profile to `/etc/<exe>/provision.conf`, last, so the file names what the last complete run applied. A teammate's machine reads it to fill the form.

### 3.2 The engine, extended (PRs 2 and 3)

**Programs**, each allowed only in the exact argv shape below, checked in `checkOperations` as `linkOf` checks links. `<u>` matches `UNIX_NAME`, `<n>` is an integer, and paths are the fixed ones shown:

| Program | Shapes |
|---|---|
| `useradd` | `useradd --create-home --user-group --shell /bin/bash -- <u>` |
| `install` (new shapes) | `install -d -o <u> -g <u> -m 0755 -- /var/www`; `install -d -m 0755 -- /etc/ssh/<exe>-keys`, `-- /etc/<exe>`; `install -d -m 0700 -- /var/lib/<exe>/provision`; `install -m 0600 -- /dev/null /var/lib/<exe>/swapfile` |
| `fallocate` | `fallocate -l <n>MiB -- /var/lib/<exe>/swapfile` |
| `mkswap` | `mkswap -- /var/lib/<exe>/swapfile` |
| `timedatectl` | `timedatectl set-timezone <tz>`; `timedatectl set-ntp true` |
| `sshd` | `sshd -t` (validate) |
| `systemctl` (new shapes) | `reload ssh`; `daemon-reload`; `enable --now <exe>-swap.service`, `nginx`, `supervisor`, `fail2ban` |
| `curl` | `curl -fsSL --proto =https --tlsv1.2 --max-time 120 -o /var/lib/<exe>/provision/<file> <url>`, where `(file, url)` is `composer-setup.php` with `https://getcomposer.org/installer`, or `installer.sig` with `https://composer.github.io/installer.sig` |
| `php` | `php -r <COMPOSER_VERIFY> -- <setup> <sig>` with the one constant `COMPOSER_VERIFY` text; `php <setup> --quiet --install-dir=/usr/local/bin --filename=composer` |
| `rm` (new shape) | `rm -f -- /var/lib/<exe>/provision/composer-setup.php /var/lib/<exe>/provision/installer.sig` |

**Managed paths** (contract patterns in PR 1; the core's name rule in PR 2):

| Path | Header | Area |
|---|---|---|
| `/etc/ssh/sshd_config.d/00-<exe>-keys.conf`, `00-<exe>-hardening.conf` | `#` | `provision` |
| `/etc/ssh/<exe>-keys/<u>` | `#` (sshd ignores `#` lines in key files) | `provision` |
| `/etc/systemd/system/<exe>-swap.service` | `#` | `provision` |
| `/etc/apt/apt.conf.d/<exe>-auto-upgrades` | `//` (new in `header.ts`) | `provision` |
| `/etc/apt/sources.list.d/<exe>-nodesource.sources` | `#` | `provision` |
| `/etc/<exe>/provision.conf` | `#` | `provision` |

The name rule's exceptions are exact: the `00-` prefix only in `sshd_config.d`, and a bare user name only inside `/etc/ssh/<exe>-keys/`.

**Other engine changes (PR 2):**
- `planWith` (§2 choice 5);
- `isSameMachine` links (§3.6);
- the firewall `apply` with `enable: true`, and planning from a given read, so the firewall module can plan an empty, inactive ufw;
- the probe accepting Ubuntu 26.04, and `plan.ts:301`'s message following it.

### 3.3 The run: one approval, then each change set planned again (DEPLOY-33, DEPLOY-36)

**Plan** (`deploy.provision.plan { serverId, profile, context? }`):

1. Refuse on any failed precondition, and on `rootLoginInUse` (`rootLogin: 'no'` while the provisioning login is root) or `deployUserSystem`.
2. Open one session, probe once, and run each module's check (§3.4). A module is `off` (the profile turns it off), `done` (its check found everything in place), or `apply` with its change sets, planned through `planWith`.
3. **The context** is the Project environment when `context` names one: it must be linked to this Server or to one of the same machine, so team floors apply. Otherwise it is the Server's own tag.
4. **The rung** is `provision`'s for that context, raised (`atLeast`) to the highest rung of any change set in the plan. A gate only ever raises.
5. **The hash** is SHA-256 of canonical JSON over `{ applet: 'deploy', kind: 'provision', serverId, profile, context, modules: [{ id, state, changeSets: [{ request, riskClass, operations }] }], createdAt }`, salted as #293's change-set hash is.
6. **Register one preview:** class `provision`, target the Server's name, the hash, and a facts-only summary (`provision web-1 · 9 modules · 13 change sets · nginx, PHP 8.4, MySQL`). The plan lives 15 minutes.

**Apply** (`deploy.provision.apply { planId, hash }`):
- Phase 2's checks: `PREVIEW_REQUIRED` for a stale or expired hash, and the Server binding (host, port, user and tag, as #284 added).
- `requireApproval` with that hash, `atLeast`, and the link `deploy.openServer { serverId }`. A declined prompt registers the preview again while the plan is valid.
- `provisionRunning` while this machine already runs one for that Server.
- Then the run record (`provision_runs`), the event `deploy.provision.changed`, and `{ provisionId }`.

**The driver** (`provision/run.ts`), for each approved change set, in module order:

1. **Plan it again** over a new session (`planWith`), and compute SHA-256 of its operations.
   - Equal to the approved operations' hash: start it.
   - The module's check is now `done`: mark it `skipped`, and go on.
   - Anything else: stop the run `failed`, with `changedSincePlan` naming the module. Nothing of it or after it ran.
2. **Start the job** through `jobs.start` with the fresh change set: its fresh `beforeHash`es, and a fresh guard read. The approval covered these exact operations.
3. **Wait for the job to end.**
   - `succeeded` goes on.
   - `failed`, `reverted` or `cancelled` ends the run `failed` or `cancelled`. Earlier modules stay: each left the server valid, and the plan said so.

So the approval binds what runs, change sets older than 15 minutes don't matter, and a run continued after a restart re-checks every module first.

**Re-attach:**
- After a core restart, a running run is `detached`.
- `deploy.provision.get` re-attaches the current module's job (`jobs.get`). When it ends, the driver continues with step 1 for the next one.
- A run exists only once approved, so a re-attach never approves anything.

**Cancel** (`deploy.provision.cancel`) cancels the current job with Phase 2's semantics (nothing before `files`, restored after it), and ends the run `cancelled`.

**Records:**
- `provision_runs(id PK, server_id NULL REFERENCES servers(id) ON DELETE SET NULL, server_name, project_id NULL REFERENCES projects(id) ON DELETE SET NULL, environment_key NULL, profile_json, plan_json, hash, approval_id, state, modules_json, error_code, error_message, started_at, finished_at)`, with an index on `(server_id, started_at)`, pruned to `deploy.historyLimit` per Server.
- `plan_json` keeps each change set's request and operations hash, not file text.
- `modules_json` keeps each module's state and job ids. Module jobs are ordinary `server_jobs` rows, so they also show in the Server's Activity.

**Timeline and notifications:**
- Started from a Project: a `provision` entry at the start (`outcome: null`) and one at the end, with `ProvisionTimelineData`.
- Notifications: "Provisioning web-1 finished"; "… failed at 'PHP 8.4'"; "… stopped: SSH changes were reverted". Each links with `deploy.openServer { serverId, provisionId }`.

### 3.4 The modules: what each checks and applies (DEPLOY-34, DEPLOY-35)

In run order. "Check" is what the plan reads to decide `done`. "Kind" answers the brief's question: a **file** change set writes managed files (headers and drift apply); a **package** change set installs; a **one-off** change set runs argv commands that leave no managed file, and its check is its only record.

| Module | Check (`done` when) | Change sets and operations | Kind | Class | Server reaches |
|---|---|---|---|---|---|
| `base` | every package installed | packages `curl git unzip acl ca-certificates ufw software-properties-common` | package | `provision` | the Ubuntu archive and security mirrors |
| `user` | the user exists (uid ≥ 1000), `/var/www` is theirs, the keys file and `00-<exe>-keys.conf` are as rendered, and `sshd -T` lists the keys path | before: `useradd` (absent user), `install -d … /var/www` (other owner), `install -d /etc/ssh/<exe>-keys`; files: `/etc/ssh/<exe>-keys/<u>` (the profile's keys), `00-<exe>-keys.conf` (`AuthorizedKeysFile .ssh/authorized_keys .ssh/authorized_keys2 /etc/ssh/<exe>-keys/%u`); validate `sshd -t`; reload `systemctl reload ssh`; **sshd guard**, logins: the provisioning login and `<u>` | file + one-off | `provision` | — |
| `ssh` | `sshd -T` already says `passwordauthentication no`, `kbdinteractiveauthentication no` and the profile's `permitrootlogin`, and the drop-in is as rendered | files: `00-<exe>-hardening.conf` (`PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `PermitRootLogin prohibit-password` or `no`); validate `sshd -t` plus the effective check (§3.5); reload; **sshd guard**, same logins | file | `provision` | — |
| `swap` | any swap is active, or `swapMiB` is 0 (`off`) | files: `<exe>-swap.service`; after: `install -m 0600 /dev/null <file>`, `fallocate`, `mkswap`, `systemctl daemon-reload`, `systemctl enable --now <exe>-swap.service`. Refused on btrfs (`swapUnsupported`) | file + one-off | `provision` | — |
| `time` | `timedatectl show` has the profile's timezone and `NTP=yes` | before: `timedatectl set-timezone <tz>`, `timedatectl set-ntp true` (whichever NTP client the image has) | one-off | `provision` | the image's NTP pool |
| `firewall` | ufw is active and allows the sshd port, 80 and 443 over tcp | Phase 2 `firewall apply { rules: live rules + the missing ones, enable: true }`, guarded as Phase 2 does. With ufw absent at plan time, it is planned from an empty, inactive ufw (§1.2 item 11) | one-off (ufw argv) | `provision` | — |
| `nginx` | installed and enabled | packages `nginx`; `systemctl enable --now nginx`. The default site stays | package | `provision` | archive |
| `php` | each version installed with FPM active, and the CLI default set | Phase 2 `php install` per missing version, then `php cliDefault` | package | `provision`, `write` | Phase 2's PPA hosts |
| `composer` | `/usr/local/bin/composer --version` answers | before: `install -d -m 0700 /var/lib/<exe>/provision`, both `curl`s, `php -r <COMPOSER_VERIFY>`, the installer, `rm -f` | one-off | `provision` | `getcomposer.org`, `composer.github.io` |
| `node` | `node --version` has the profile's major | NodeSource: `nodeSource` (files: the `.sources` file, with the bundled key inline), then `node` (packages `nodejs`). Archive: `node` only | file + package | `provision` | `deb.nodesource.com` or the archive |
| `database` | the service is installed | Phase 2 `service install` (`mysql`, `mariadb` or `postgresql`): localhost, socket auth, no password | package | `provision` | archive |
| `redis` | installed | Phase 2 `service install redis` | package | `provision` | archive |
| `supervisor` | installed and enabled | packages `supervisor`; `systemctl enable --now supervisor` | package | `provision` | archive |
| `certbot` | installed | packages `certbot` (certificates come later, from the TLS change set) | package | `provision` | archive |
| `unattendedUpgrades` | installed, and the file is as rendered | packages `unattended-upgrades`; files `<exe>-auto-upgrades` (`APT::Periodic::Update-Package-Lists "1"`, `APT::Periodic::Unattended-Upgrade "1"`, the PPA and NodeSource origins) | package + file | `provision` | — |
| `fail2ban` | installed and active | packages `fail2ban`; `systemctl enable --now fail2ban`. Debian's default `sshd` jail applies | package | `provision` | archive |
| `profile` | the file's body equals the profile | before: `install -d -m 0755 /etc/<exe>`; files `/etc/<exe>/provision.conf` | file | `write` | — |

**Adopting a server set up by hand** is these checks:
- what is in place is `done`;
- a `foreign` file at a managed path is shown with its diff and the warning `foreignFile`, as Phase 2 does;
- an existing deploy user (uid ≥ 1000) is kept, with `deployUserSudo` when it is in `sudo` or `admin`, or has a NOPASSWD rule;
- existing ufw rules are kept, and only the missing ones are added;
- existing swap is left alone.

### 3.5 The SSH guard: never lock the user out (PR 3, DEPLOY-34)

**Before any plan** (core, pure):
- `keyLoginRequired` and `rootLoginInUse` (§3.3).
- `noAuthorizedKeys` when the profile has no key.
- The warning `sshdMatchBlocks` when `sshd_config` or a drop-in holds a `Match` block, since one can turn password login back on for some connections.
- `passwordLoginOff`, always: password login goes for every user, not only the deploy user.
- `rootKeyLoginStays` with `prohibit-password`.

**In the job** (`JobGuard { kind: 'sshd', seconds: 120, logins }`, script built by `changes/script.ts`, library in `apply.sh`):

1. `lock`, `verify` and `files` as Phase 2 does: each file backed up, then installed.
2. **validate:** `sshd -t`, then `job_sshd_effective`. It reads `sshd -T -C user=<login>,host=<client>,addr=<client>` for each kept login and the deploy user, with the client from `$SSH_CONNECTION`, and compares the step's expected values (`passwordauthentication`, `kbdinteractiveauthentication`, `permitrootlogin`, and `authorizedkeysfile` for `user`).
   - On a mismatch, the job refuses `sshdOverridden`, naming the keyword and the login, and restores the files. Nothing was reloaded.
3. **arm,** before any reload: `setsid -f nohup bash <run>/revert.sh` as root. It sleeps 120 s, then:
   - puts each backup back (`cp -p --remove-destination`) and removes each new file;
   - runs `sshd -t`, then `systemctl reload ssh`;
   - writes `guard.settled/reverted` with how that went. A failed restore says so loudly (`revertFailed`, #284).

   Its pid goes in `revert.pid`, and the job emits `guard { pid, deadline }`.
4. **reload:** `systemctl reload ssh` (SIGHUP; existing sessions, this one included, stay up).
5. **guard:** the job waits, `waitingGuard`.

**In the core** (`jobs/jobs.ts`, `jobs/guard.ts`):
- Each try opens a **new** connection for every login that stays: the provisioning login (`servers.open(serverId)`), then the deploy user (`servers.open(serverId, …, { user, keysOnly: true })`).
- The confirm script (unchanged) runs only when every one of them succeeded, over the last one: it creates `guard.settled`, checks with `ps` that the pid is still this job's `revert.sh`, and stops it.
- Tries are spaced as #294 set (6 s, growing).
- With no full success before the deadline, the revert fires. The job ends `reverted` (`sshReverted`).
- If the core dies, the revert fires. That is the safe default.
- Cancel while waiting restores at once, as the firewall's does.

**It can't be skipped:**
- No method or field turns the guard off.
- `buildJobScript` refuses an operation that writes under `/etc/ssh/` without an sshd guard, and an sshd reload before the arm step. `sshd-script.test.ts` checks the order.
- `sshd-guard.test.ts`, on the fake backend, asserts the confirm comes from sessions opened after the reload, for every login, never from the job's own session.

**What the deploy user can't do:** add a login for itself through `/etc/ssh/<exe>-keys/<u>`, which is root's. It can still use `~/.ssh/authorized_keys`, as any user can.

### 3.6 Two logins, one machine (PRs 2, 8; Q1)

- After a successful run, the run view offers **Save a Server for deploy@web-1** (`servers.create`, §2 choice 9) and **Link environments** (the Project overview's existing link step).
- Deploys then run as the deploy user, who owns `/var/www/<site>`, with no sudo (D8). The app's user is that owner, so Phase 2's change sets no longer warn `appUserSudo`.
- **Same machine:** `linkedEnvironment` and `linkedEnvironments` (`changes/environments.ts`) accept a link to any saved Server for which `isSameMachine(server, other)` holds. Planning a site, TLS, workers or cron change set on the provisioning login's record then reaches an environment linked to the deploy user's record. The Server page lists those environments too.
- The deploy user's own Server page has no root. Its change-set actions say "Use web-1 for server changes: it's the same machine" instead of the `sudoRequired` hint, when such a record exists.

### 3.7 What provisioning never does (DEPLOY-37)

- **No password:**
  - the deploy user is created without one (`useradd` leaves it locked);
  - databases use socket auth;
  - no method, field, prompt or record carries a password.
- **No key leaves the server:** it never reads a host key, the deploy key, certbot's keys or a login's private key. It reads only the public halves in `authorized_keys`.
- **Nothing outside the profile:**
  - every change set comes from a module the profile turns on, and the plan shows each one;
  - it doesn't upgrade, reboot, uninstall or delete;
  - it never edits a file it doesn't manage (`sshd_config`, `50-cloud-init.conf`, `20auto-upgrades`, `/etc/fstab`): its drop-ins win by order instead;
  - it never touches a site, pool, worker or cron file, nor another environment's files;
  - it never writes as root under a home.
- **{brand} itself reaches only the SSH hops.**

### 3.8 The UI (PRs 7 and 8)

- **Server page, Provision tab** (`deploy.server.tabs.provision`):
  - the preconditions with their hints;
  - the profile form:
    - PHP versions (a multi-select of `8.1`–`8.5`) and the CLI default;
    - database (none, MySQL, MariaDB, PostgreSQL), Redis, and Node (none, NodeSource with major 22 or 24, Ubuntu's archive);
    - the deploy user's name, and the keys (a checklist of the login's offerable keys with fingerprints and comments, plus **Add a public key**);
    - root login (keys only, or off);
    - swap (MiB, 0 for none), timezone, unattended upgrades and fail2ban;
  - **Plan.**
- **The plan view:**
  - one row per module: its state (`done`, `off`, `apply`) and what it found (`nginx 1.24 installed`);
  - an expandable change set, reusing `OperationList.vue` and `UnifiedDiff.vue`;
  - the warnings, "The server will reach …", and the rung line;
  - **Provision** and **Discard**.
- **The run view:**
  - the modules with their states;
  - the current module's job, reusing `JobView.vue`;
  - while a guard waits: "Checking that you can still log in as root and deploy…";
  - **Cancel**;
  - at the end, the two follow-ups of §3.6.
- **Overview** offers **Provision this server** when the check finds no profile and the OS is supported. **Activity** lists provisioning runs beside jobs.
- **Text and safety:**
  - all text in `features/servers/locales/en.json`;
  - keys and comments render as text nodes;
  - pasted keys are validated with the contract's schema before **Plan**.

## 4. Security

### 4.1 The checklist, per PR

Rows are `reviewing-for-security`'s. "—" means the row's trigger isn't in the PR.

| PR | 1 IPC | 2 Window | 3 URL | 4 HTML | 5 SQL | 6 Shell/SSH | 7 Paths | 8 Untrusted input | 9 Secrets | 10 Deps |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 Contract | — | — | — | — | — | — | managed path patterns, exact | every new schema strict; public keys in the strict format; caps on every list and string | no params key matches `SECRET_NAME_PATTERN` (test) | — |
| 2 Engine | — | — | — | — | — | each new program in its exact argv shape, tested per shape | name-rule exceptions only in their folder | `isSameMachine` compares, and never builds a command | — | — |
| 3 sshd guard | — | — | — | — | — | revert script from fixed text; `ifOurs` with `ps` before `kill`; arm before reload | backups only in the run folder (#273's guards) | `sshd -T` output read as key and value, capped | the deploy-user session never offers a stored password (`keysOnly`) | — |
| 4 Provisioner | — | — | — | — | — | check script assigns values only, framed by a marker | `/etc/<exe>/provision.conf` read capped, parsed with zod | `authorized_keys` and the profile file are untrusted: strict parse, options refused, fingerprints computed in the core | records keep public keys and names only; no output in logs | — |
| 5 user, ssh | — | — | — | — | — | `useradd` argv; no write under a home | keys only under `/etc/ssh/<exe>-keys/` | user name `UNIX_NAME`, reserved list, uid ≥ 1000 | — | — |
| 6 php…firewall | — | — | — | — | — | `curl` to two fixed URLs, `php -r` with one constant; staging root-owned 0700 | — | the installer's SHA-384 checked before it runs; NodeSource key fingerprint pinned | — | the bundled NodeSource key is a data file, not a package; licence noted |
| 7–8 UI | — | — | Copy only, no new URL | keys, comments, diffs and logs as text | — | — | — | pasted keys validated before **Plan** | no secret field exists | — |
| 9 Tests, docs | — | — | — | — | — | VM cloud-init's test key only; `multipass` as argv | `test/vm` scripts write only under their own folder | — | the VM's test key is a fixture, generated per run, never committed | Multipass is a maintainer tool, not a dependency |

### 4.2 The Phase 2 review rules, applied here

| Rule (from `briefs/deploy-phase2-plan.md`) | Here |
|---|---|
| Files are `root:root` 0644/0755 (#284) | every provisioning file (§3.2); the keys folder 0755 |
| Allow-listed programs, never a shell (#284) | §3.2's exact shapes |
| `umask 022` for privileged commands (#284) | unchanged: `job_root` and `job_command` already do it |
| Values checked per format, refused, not escaped (#290, #292) | user name, keys, timezone, PHP versions, Node major, swap size (§3.1, §5.1) |
| Never another environment's files (#290, #292) | provisioning writes no site, pool, worker or cron file (§3.7) |
| Approval bound to what was rendered (#292) | one hash over every change set; each one planned again and run only if identical (§3.3) |
| Bind the Server at apply (#284) | host, port, user and tag at apply, and before each module |
| Run folders and their parents can't be swapped (#273) | unchanged for jobs; downloads go to root's `/var/lib/<exe>/provision` |
| The lockout guard and timed revert (#294) | sshd's guard (§3.5) and the firewall's own |
| A failed revert is reported loudly (#284) | the sshd revert reports `revertFailed` the same way |
| No secrets in records (#273, #293) | none exist; public keys and names only |
| A re-attach never approves (#263, #286) | a run exists only after approval; re-attach continues it and re-checks every module (§3.3) |

## 5. Contract items (PR 1, 2.31.0)

All additive. Defaults keep stored rows and old files parsing.

### 5.1 The profile (`applets/deploy/provision.ts`, new)

| Field | Rule | Suggested default |
|---|---|---|
| `php` | 1–4 unique versions, `^\d{1,2}\.\d{1,2}$` | the linked recipes' versions, else `["8.4"]` |
| `cliDefault` | one of `php` | the newest of them |
| `database` | `none` \| `mysql` \| `mariadb` \| `postgresql` | `none` |
| `redis` | boolean | false |
| `node` | `{ source: 'nodesource', major }` (even, 20–40) \| `{ source: 'archive' }` \| null | `{ source: 'nodesource', major: 24 }` |
| `deployUser` | `UNIX_NAME`, not reserved | `deploy` |
| `authorizedKeys` | 1–20 public key lines (≤ 16 KiB each), strict format, no options | the login's offerable keys |
| `rootLogin` | `keys` \| `no` | `keys` |
| `swapMiB` | 0, or 256–65,536 | 2,048 |
| `timezone` | the pattern of §3.1, ≤ 64 | `UTC` |
| `unattendedUpgrades` | boolean | true |
| `fail2ban` | boolean | false |

`ProvisionProfileSchema` is a strict object with `version: 1`.

### 5.2 Methods and types

| Method | Params → result |
|---|---|
| `deploy.provision.check` | `{ serverId }` → `ProvisionCheck { preconditions (≤ 8), loginKeys: { type, fingerprint, comment, offered, line }[] (≤ 50), profile: ProvisionProfile \| null, suggested: ProvisionProfile, facts, warnings }` |
| `deploy.provision.plan` | `{ serverId, profile, context?: { projectId, environmentKey } }` → `ProvisionPlan` |
| `deploy.provision.apply` | `{ planId, hash }` → `{ provisionId }` |
| `deploy.provision.discard` | `{ planId }` → void |
| `deploy.provision.get` | `{ provisionId }` → `ProvisionRun` (re-attaches and continues) |
| `deploy.provision.list` | `{ serverId, cursor?, limit (1–50) }` → `{ runs: ProvisionRunSummary[] (≤ 50), nextCursor }` |
| `deploy.provision.cancel` | `{ provisionId }` → void |

Every id is bounded (1–256), as #263 required.

- `PROVISION_MODULES`: the sixteen ids of §3.4.
- `ProvisionPlan`: `{ planId, serverId, serverName, profile, modules: { id, state: 'done' | 'off' | 'apply', found (≤ 256), changeSets: ServerChangeSet[] (≤ 6) }[], riskClass: 'provision', rung: DeployRungInfo, context, hash, serverReaches (≤ 32), warnings, createdAt, expiresAt }`.
- `ProvisionRunSummary`: `{ provisionId, serverId, serverName, projectId, environmentKey, state: 'running' | 'waitingGuard' | 'succeeded' | 'failed' | 'cancelled' | 'detached', currentModule, startedAt, finishedAt, failedModule }`.
- `ProvisionRun`: the summary plus `{ profile, modules: { id, state: 'done' | 'off' | 'pending' | 'running' | 'waitingGuard' | 'succeeded' | 'skipped' | 'failed' | 'reverted' | 'cancelled' | 'stopped', jobIds (≤ 6) }[], error }`.
- `PROVISION_WARNINGS`: `deployUserSudo`, `sshdMatchBlocks`, `passwordLoginOff`, `rootKeyLoginStays`, `profileUnreadable`.
- `DEPLOY_SERVER_REASONS +=` `noSystemd`, `noApt`, `keyLoginRequired`, `rootLoginInUse`, `noAuthorizedKeys`, `deployUserReserved`, `deployUserSystem`, `swapUnsupported`, `timezoneUnknown`, `phpUnavailable`, `provisionRunning`, `sshdOverridden`, `sshReverted`, `revertFailed` (if #284's isn't a reason yet).

### 5.3 Change sets (`applets/deploy/changes.ts`, `server.ts`)

- `SERVER_AREAS +=` `provision`, and `MANAGED_FILE_AREAS +=` `provision`.
- `ServerChangeRequest +=` `{ area: 'provision', step, … }`, a strict union per step carrying only that step's values:
  - `base {}`, `user { user, keys, rootLogin }`, `ssh { user, rootLogin }`, `swap { mib }`, `time { timezone }`;
  - `nginx {}`, `composer {}`, `nodeSource { major }`, `node { source, major? }`, `supervisor {}`, `certbot {}`;
  - `unattendedUpgrades { origins: ('ondrejPhp' | 'nodesource')[] }`, `fail2ban {}`, `profile { profile }`.
- The firewall `apply` gains `enable?: boolean`.
- `MANAGED_PATH_PATTERNS +=` §3.2's six patterns.
- The job guard event gains `kind: 'firewall' | 'sshd'` (absent reads as `firewall`).

### 5.4 Elsewhere

- **`servers.ts`:** `isSameMachine(a, b)` (§2 choice 8).
- **`timeline.ts`:** `TIMELINE_KINDS +=` `provision`, with `ProvisionTimelineData { provisionId, server, modules: string[] (applied), outcome, durationMs }`.
- **`handoffs.ts`:** `deploy.openServer` gains `provisionId?`.
- **`events.ts`:** `deploy.provision.changed { run: ProvisionRunSummary }` (broadcast).
- **`version.ts`:** 2.31.0, or the next free minor at merge.

**The mock** (`packages/mock-core/src/applets/deploy/`) implements every new method and event. The `deploy` scenario gains:
- `fresh-1`: Ubuntu 24.04, root by key, nothing installed;
- `half-1`: built by hand: nginx and PHP 8.3, swap, a `deploy` user in `sudo`, and a foreign `/etc/apt/apt.conf.d/<exe>-auto-upgrades`;
- `old-1`: Ubuntu 22.04, refused;
- `lockout-1`: its `user` guard reverts, so the UI shows `sshReverted`.

Contract cases cover each method on the mock, `mockOnly: '<PR>'` for the core.

## 6. PRs in order

```
PR 1 contract + mock ─┬─► PR 2 engine ─┬─► PR 3 sshd guard ─────────────┐
                      │                └─► PR 4 provisioner ─┬─► PR 5 user, ssh ◄┘
                      │                                      └─► PR 6 php, composer, node, database, redis, firewall
                      ├─► PR 7 Provision tab: form and plan ─► PR 8 run, history, deploy Server
                      └─► PR 9 VM harness (scripts first; its tests land after PRs 5, 6 and 8)
```

**Parallelism:**
- After PR 1: PR 2, PR 7 and PR 9's harness scripts.
- After PR 2: PR 3 and PR 4 at once. Their files don't overlap: PR 3 owns `script.ts`'s guard part, `apply.sh`, `jobs/**` and `servers/service.ts`; PR 4 owns `provision/**`, `areas/provision/**` and the store.
- After PR 4: PR 6; and PR 5 once PR 3 has merged too.
- At most four workers at once.

**Shared files:**
- `changes/script.ts`: PR 2 (programs), then PR 3 (guard): serial.
- `changes/areas/index.ts`: PR 4 registers the area, and PRs 5–6 add their steps to `areas/provision/index.ts`.
- The deploy `service.ts`: PR 4 adds one block.

Sizes: S ≈ half a day, M ≈ a day, L ≈ two days.

### PR 1 — Contract 2.31.0, with the mock and contract cases (15.17, 15.19 mock) — L

Title: `feat(contracts): deploy Phase 3 provisioning (2.31.0, DEPLOY-31 to DEPLOY-37)`.

**Lane:**
- `packages/contracts/src/applets/deploy/**`;
- `packages/contracts/src/{servers,timeline,handoffs,methods,events,index,version}.ts` and their tests;
- `packages/mock-core/src/applets/deploy/**` and the `deploy` scenario's fixtures;
- core stubs: `packages/core/src/applets/deploy/handlers/provision.ts` (`UNSUPPORTED`, naming PR 4);
- `test/contract/deploy-provision.contract.ts`.

- [ ] **Task 1, tests first:**
  - `provision.test.ts`: §5.1 accepted and refused (reserved and system users, keys with options, a key with a newline, RSA below 2,048 bits, every cap, the timezone pattern, the Node major);
  - `changes.test.ts`: every provision step, `enable`, the six managed patterns accepted and near-misses refused (`01-…`, `/etc/ssh/sshd_config.d/<exe>-x.conf` without `00-`, a keys path with `..`);
  - `servers.test.ts`: `isSameMachine` (case, port, hop order, hop user);
  - the secret-name test over every `deploy.provision.*` params schema;
  - `catalog.test.ts`'s method and event counts, and `handoffs.test.ts`.
- [ ] **Task 2:** the schemas and types of §5.
- [ ] **Task 3:** the mock and its scenario, with `mock-core/test/deploy/provision.test.ts` and `every-method.test.ts`.
- [ ] **Task 4:** the contract cases, `mockOnly` per PR.

### PR 2 — Engine extensions (15.18a) — M

Title: `feat(deploy): engine programs, managed paths and same-machine links for provisioning (DEPLOY-33, DEPLOY-35)`.

**Lane:**
- `packages/core/src/applets/deploy/changes/{script,templates,header,plan,environments}.ts` and `areas/firewall.ts`;
- `packages/core/src/servers/probe.ts` (26.04; a lane amendment, shared core);
- `packages/core/test/deploy/changes/**` for those files, and `probe.test.ts`.

- [ ] **Tests first:**
  - each §3.2 shape accepted, and each near-miss refused (an extra flag, another URL, another path, `php -r` with other text, `useradd` without `--`);
  - the name-rule exceptions apply only in their folder;
  - the `//` header parses and stamps;
  - `planWith` plans the same change set as `plan()`, and registers nothing;
  - same-machine links: a site change set on record A for an environment linked to record B, and refused for a different jump host;
  - the firewall `apply` with `enable: true` (guard over the desired rules, with `enable` last), and planning from an empty, inactive read;
  - the probe: 26.04 supported, 22.04 not.
- [ ] **Build.**

### PR 3 — The sshd guard (15.18b) — M

Title: `feat(deploy): a timed revert and fresh-session proof for sshd changes (DEPLOY-34)`.

**Lane:**
- `changes/script.ts` (the `JobGuard` union, the sshd steps, the order checks) and `changes/apply.sh` (arm, the files revert, `job_sshd_effective`, restore-now on cancel);
- `jobs/{jobs,guard,protocol,records}.ts` (proof over several logins, and the naming of "firewall" generalised to "guarded");
- `packages/core/src/servers/service.ts` (`open(…, { user, keysOnly })`; a lane amendment);
- `packages/core/test/deploy/changes/sshd-script.test.ts`, `packages/core/test/deploy/jobs/sshd-guard.test.ts`, and the sshd cases of `apply-script.test.ts`, run with the local bash and fake `sudo`, `sshd` and `systemctl` functions.

- [ ] **Tests first:**
  - arm before reload, and no reload without arm;
  - `sshd -T` mismatch → `sshdOverridden`, files restored, nothing reloaded;
  - the revert restores the backups and removes new files, then reloads, and a failed restore reports `revertFailed`;
  - the confirm only after every login's fresh session, and never over the job's session;
  - one login failing → `reverted`;
  - a core restart while `waitingGuard` → re-attach proves again;
  - cancel while waiting restores at once;
  - `keysOnly` never asks for a password secret;
  - the firewall's tests unchanged and green.
- [ ] **Build.**

### PR 4 — The provisioner (15.18c) — L

Title: `feat(deploy): provisioning checks, plan, one approval and a re-checked run (DEPLOY-31 to DEPLOY-33, DEPLOY-35 to DEPLOY-37)`.

**Lane:**
- `packages/core/src/applets/deploy/provision/**` (`check.ts`, `keys.ts`, `profile.ts`, `plan.ts`, `run.ts`, `records.ts`, `timeline.ts`);
- `changes/areas/provision/{index,base,swap,time,nginx,supervisor,certbot,unattended-upgrades,fail2ban,profile}.ts` and their templates;
- `changes/areas/index.ts`, `handlers/provision.ts`, and one block in `service.ts`;
- `store/migrations/<next>-provision-runs.sql` and `store/sqlite/provision-runs.ts` (may touch `store/types.ts`, `store/sqlite/index.ts`);
- `packages/core/test/deploy/provision/**`.

- [ ] **Tests first:**
  - **The check:** recorded outputs of fresh 24.04 and 26.04, a hand-built server, 22.04 and Debian (refused); a forged marker ignored; every field capped.
  - **`keys.ts`:** every key type, options refused, fingerprints equal to `ssh-keygen -lf` on fixtures.
  - **The plan:**
    - `done`, `off` and `apply` per module;
    - the hash covers every change set's operations;
    - the rung is the highest of all;
    - the context is an environment of the same machine;
    - `rootLoginInUse`;
    - one session for the whole plan.
  - **`run.ts`** (fake jobs and a fake re-plan):
    - identical → started;
    - now `done` → `skipped`;
    - different → `changedSincePlan`, nothing started;
    - a failed or reverted job stops the run;
    - cancel;
    - re-attach continues and re-plans;
    - a second apply → `provisionRunning`.
  - **Each module here:** rendered files (goldens), and its check's `done` cases.
  - **Records and timeline:** the round trip, pruning, and no secret-named key.
- [ ] **Build.**

### PR 5 — The `user` and `ssh` modules (15.18d) — M

Title: `feat(deploy): the deploy user, its keys and SSH hardening (DEPLOY-34)`.

**Lane:** `changes/areas/provision/{user,ssh}.ts`, their templates (`sshd-keys.conf`, `sshd-hardening.conf`, the keys file), and `packages/core/test/deploy/provision/{user,ssh}.test.ts`.

- [ ] **Tests first:**
  - review focus 1, 4 and 7;
  - a new user, an existing one, a system user (refused), and one in `sudo` (`deployUserSudo`);
  - `/var/www` owned by someone else changes only its own owner;
  - the keys file holds exactly the profile's keys;
  - `rootLogin: 'no'`;
  - the expected `sshd -T` values per step;
  - a re-run plans nothing.
- [ ] **Build.**

### PR 6 — PHP, Composer, Node, the database, Redis and the firewall (15.18e) — M

Title: `feat(deploy): PHP, a verified Composer, Node, services and the firewall in provisioning (DEPLOY-35)`.

**Lane:**
- `changes/areas/provision/{php,composer,node,services,firewall}.ts`;
- `provision/keys/nodesource.asc` (with its fingerprint in a test);
- the `.sources` template;
- `packages/core/test/deploy/provision/{php,composer,node,services,firewall}.test.ts`.

- [ ] **Tests first:**
  - PHP plans Phase 2's requests, only for missing versions, then `cliDefault`;
  - `phpUnavailable` on a release the PPA lacks;
  - Composer: the exact argv; `COMPOSER_VERIFY` refuses a mismatched or empty signature (run with the local `php`, skipped without it);
  - Node: NodeSource gives two change sets in order, and the archive gives one; the key's fingerprint is pinned;
  - services plan Phase 2's `service install`;
  - the firewall plans one `apply` with `enable`, and with ufw absent, its plan equals the one made after installing an empty ufw.
- [ ] **Build.**

### PR 7 — UI: the Provision tab, the profile form and the plan (15.19a) — M

Title: `feat(deploy): the Provision tab, its profile form and plan (DEPLOY-31 to DEPLOY-33)`.

**Lane:** `packages/app/src/applets/deploy/features/servers/**` (`ProvisionTab.vue`, `ProfileForm.vue`, `AuthorizedKeys.vue`, `ProvisionPlan.vue`, `stores/provision.ts`, locales, README) and `packages/app/test/browser/deploy-provision.spec.ts`.

**Test ids:**
- `deploy.server.tabs.provision`;
- `deploy.provision.precondition.<id>`;
- `deploy.provision.profile.<field>`, `deploy.provision.key.<n>`, `deploy.provision.key.add`;
- `deploy.provision.plan`, `deploy.provision.module.<id>`, `deploy.provision.apply`, `deploy.provision.discard`.

- [ ] **Tests first:**
  - `old-1`'s refusal and hint;
  - `fresh-1`'s form, pre-filled;
  - a pasted key with options refused before **Plan**;
  - `half-1`'s plan with `done` modules and warnings;
  - a change set expands with its diff as text;
  - the rung line;
  - keyboard walk and axe in both themes.
- [ ] **Build.**

### PR 8 — UI: the run, history and the deploy user's Server (15.19b) — M

Title: `feat(deploy): provisioning runs, their history and the deploy user's Server (DEPLOY-34, DEPLOY-36)`.

**Lane:** `features/servers/**` (`ProvisionRun.vue`, the Activity and Overview additions, and the same-machine hint), and `deploy-provision.spec.ts` cases.

**Test ids:**
- `deploy.provision.run.<provisionId>`, `deploy.provision.cancel`;
- `deploy.provision.saveDeployServer`, `deploy.provision.linkEnvironments`;
- `deploy.server.overview.provision`.

- [ ] **Tests first:**
  - a run streams module by module;
  - the guard's waiting line;
  - `lockout-1` shows `sshReverted` and offers **Plan again**;
  - **Save a Server** creates a record with the deploy user and nothing secret;
  - the same-machine hint on the deploy user's Server page.
- [ ] **Build.**

### PR 9 — VM harness, integration, e2e spec, manual checks and docs (15.20) — M

Title: `test(deploy): the provisioning VM harness, integration and e2e specs, docs (DEPLOY-31 to DEPLOY-37)`.

**Lane:**
- `test/vm/**`: Multipass scripts, cloud-init, README;
- root `package.json` scripts `test:vm:up`, `test:vm`, `test:vm:status`, `test:vm:down` (a lane amendment), and their row in AGENTS.md's command table (a lane amendment);
- `packages/core/test/vm/provision.vm.test.ts`, kept out of `pnpm test`;
- `packages/core/test/integration/deploy-provision.integration.test.ts`;
- `e2e/specs/deploy-provision.spec.ts`, `e2e/pages/deploy.ts`, `e2e/seed/deploy.ts`;
- `e2e/manual-checks.yaml`, `e2e/TRACEABILITY.md`, `e2e/traceability/requirements.json`;
- `docs/site/deploy/provisioning.md`.

**The harness:**
- `pnpm test:vm:up` launches `<exe>-vm-2404` and `<exe>-vm-2604` with cloud-init: root by a test key generated per run under `test/vm/.state/` (git-ignored), and `ssh_pwauth: true` with a root password, so `50-cloud-init.conf` says `PasswordAuthentication yes`.
- It writes each VM's address for the tests. `down` deletes and purges both.

**VM tests (run only on a machine with Multipass):**
1. A fresh provision on each release. Then, over SSH:
   - password login is refused;
   - root by key and the deploy user by key both work;
   - `sshd -T` shows the hardened values;
   - ufw is active with the SSH port, 80 and 443;
   - swap is active;
   - the timezone and NTP are set;
   - PHP-FPM is active;
   - `composer --version`, and `node --version` with the major;
   - MySQL by socket;
   - `apt-config dump` shows the periodic settings and the origins.
2. A second run plans nothing.
3. A profile whose keys this machine doesn't hold: the `user` guard reverts, sshd is unchanged, and the root login still works.
4. The core killed during the `ssh` guard: within 130 s, password login works again, as before.
5. A hand-built VM (a `deploy` user in `sudo`, nginx installed by hand): adopted with `deployUserSudo`, and only the missing modules applied.

**Integration (Docker, dev run only):** `provision.check` against `server-lab` refuses `noSystemd` and parses its keys and facts.

**e2e (written, not run):** the Provision tab on `server-lab` shows the `systemd` precondition and its hint, and **Plan** is disabled.

**Manual checks:**
- a real VPS (DigitalOcean or Hetzner, root by key, cloud-init);
- an AWS-style `ubuntu` sudo login with `rootLogin: 'no'`;
- closing the laptop mid-run, then re-attaching;
- the Windows run.

## 7. Questions for the maintainer (the build uses the default unless you say otherwise)

| # | Question | Default |
|---|---|---|
| Q1 | Who logs in after provisioning? | **Two logins:** a deploy user without sudo for deploys and the app, and the provisioning login (root by key, or the image's sudo user) for server changes. A second Server record for the deploy user, and same-machine links (§3.6). Alternatives: one deploy user with passwordless sudo (one record, but every change set warns `appUserSudo` and a bug in the app is root); or switch the record to the deploy user, as §3.14 says, and lose server management |
| Q2 | Root login | **Keys only (`prohibit-password`).** `no` is offered when the provisioning login isn't root. The brief's "no root login" would lock out the usual VPS login |
| Q3 | Where the deploy user's keys live | **`/etc/ssh/<exe>-keys/<user>`, root's, read through an sshd drop-in,** so root never writes into a home the app controls. Alternative: `~deploy/.ssh/authorized_keys` written as root (the link swap of review focus 4) |
| Q4 | Composer | **The official installer, its SHA-384 checked against `composer.github.io/installer.sig`.** Alternative: Ubuntu's `composer` package (its `php-*` dependencies pull the PPA's newest PHP) |
| Q5 | Node | **NodeSource, Node 24 LTS,** with its key bundled and pinned. Alternatives: Ubuntu's archive only (Node 18 on 24.04); no Node on servers |
| Q6 | SSH hardening and the firewall as profile switches | **Always on,** each with its guard. Alternative: switches (a server with only a cloud firewall) |
| Q7 | Swap | **2 GiB, added only when the server has none;** never resized or removed. Alternative: size from memory |
| Q8 | Ubuntu 26.04 | **In Phase 3,** for provisioning and Phase 2's areas, checked on the VM. PHP refuses `phpUnavailable` if the PPA lacks it. Alternative: 24.04 only until the VM run passes |
| Q9 | Adopt an existing checkout (D18) | **Waits.** The `script` strategy already deploys a checkout in place. Moving a live site into `releases/` moves its `.env`, `storage` and uploads, and changes nginx's root, all at once: an app migration with downtime risk, not provisioning. If wanted later: "adopt by copy" (copy into a new path's first release and `shared/`, never touching the old checkout, then switch with the site change set) as an optional PR 10 |
| Q10 | How a run is detached | **One job per change set, sequenced by the core,** each planned again and run only if identical. A closed laptop stops between modules, and re-attaching continues. Alternative: one job for every module (a new job format; the guards still need the core) |
| Q11 | Upgrades | **No `apt-get upgrade`.** Unattended upgrades handle security fixes, including the PPA's and NodeSource's origins. Alternatives: a full upgrade first; Ubuntu's origins only |
| Q12 | The profile file | **`/etc/<exe>/provision.conf`:** the managed header, then JSON. Alternative: `provision.json` without a header (no drift) |
| Q13 | fail2ban | **Off by default;** Debian's default `sshd` jail when on |
| Q14 | Lane amendments | **Approve:**<br>• `packages/core/src/servers/{probe,service}.ts` (PRs 2 and 3);<br>• the store migration (PR 4);<br>• root `package.json` scripts and AGENTS.md's command table (PR 9);<br>• `test/vm/**` (PR 9) |
| Q15 | Requirement ids | **DEPLOY-31 to DEPLOY-37** as in §1.3 edit 1 |

## 8. Requirement coverage

| Id | PRs | Unit / contract | Browser | Integration / VM / e2e |
|---|---|---|---|---|
| DEPLOY-31 | 1, 4, 7 | `check.test.ts`, contract | `deploy-provision.spec.ts` | integration, e2e |
| DEPLOY-32 | 1, 4, 7 | `provision.test.ts`, `profile.test.ts` | `deploy-provision.spec.ts` | VM 1, 2 |
| DEPLOY-33 | 1, 2, 4, 7 | `plan.test.ts`, `run.test.ts` | `deploy-provision.spec.ts` | VM 1 |
| DEPLOY-34 | 3, 5, 8 | `sshd-script.test.ts`, `sshd-guard.test.ts`, `user.test.ts`, `ssh.test.ts` | `deploy-provision.spec.ts` | VM 1, 3, 4; manual |
| DEPLOY-35 | 2, 4, 5, 6 | the module tests | — | VM 1, 2, 5 |
| DEPLOY-36 | 1, 4, 8 | `run.test.ts`, `records.test.ts` | `deploy-provision.spec.ts` | VM 4; manual (laptop) |
| DEPLOY-37 | 1, 3–6 | the secret-name test, `keys.test.ts`, `composer.test.ts` | — | VM 1 |

# `deploy` Phase 4: after the deploy — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Write each task's tests first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** plan only (brief `briefs/deploy-phase4-plan.md`). No code until the coordinator approves it.

**Goal:** the six "Later" items of the `deploy` design §2.4 that help someone who has just deployed with {brand}, in this order of value to a user testing the suite:
1. **Smoke checks** (workflow 10, `deploy.runSmokeChecks { deployId }`): read-only `code` snippets and `database` sanity queries after a deploy, each through its own applet's safety rules. A failed check offers rollback; it never rolls back by itself.
2. **Log tailing** across sources with deploy markers: the app log, nginx's, PHP-FPM's and the queue workers'. Read-only, bounded, redacted.
3. **A read-only security audit:** what a read-only probe sees (sshd, the firewall, unattended upgrades, sudo users, listening ports), each finding with a fix through the existing provision modules. It never changes anything by itself.
4. **Server-side backup timers:** a systemd timer through the Phase 2 change-set engine (previewed, approved, with Undo) that dumps a database to a folder on the server, with retention. No credentials in unit files.
5. **Heartbeats** through a Healthchecks.io check, or any https URL the user enters, pinged only by the server's timers. The URL is a secret: stored encrypted, never shown again, never in a record.
6. **Push-to-deploy** through a generated CI workflow that runs the same server-side script. {brand} writes the workflow file only when the user presses a button that says so, and the user commits it.

Items 1–3 need nothing new on the server. Item 4 adds systemd timers to the engine, and item 5 builds on it. Item 6 is the largest change to who can deploy, so it comes last.

**Architecture:**
- **No agent, no daemon** (design §1.3). Every server-side piece is a file the user approved, owned and run by the user's own systemd. {brand} never runs anything in the background on its own.
- **No second engine.** Backup and heartbeat timers are a new change-set area (`backup`, `heartbeat`). Each is planned, previewed, approved at its rung, and applied and reverted by Phase 2 jobs. Fixes from the audit open the Provision tab pre-filled; they never apply.
- **Each applet keeps its own safety.** Smoke checks run `code` snippets at the `readOnly` level through `code`'s server runner, and SQL through the database runtime's read-only path (`checkAppReads`, a read-only session). `deploy` imports neither applet: they cooperate through a core seam that `code` registers, as release gates do (§3.1.3).
- **Contract:** one additive PR first, **2.35.0** (`dev` is at 2.34.0), 02-contracts **§5.al**. It carries the mock and the contract cases, as earlier phases' PR 1 did.

**Tech stack:** as Phase 3. TypeScript, zod 4, Vue 3 with the `Common*` wrappers, Vitest. On the server: bash, coreutils, systemd, OpenSSH, iproute2 (`ss`), apt, and the database's own dump tool. The Multipass VM harness for timers, the audit and logs. No new npm dependency.

**Spec and inputs:**
- `docs/superpowers/specs/2026-10-20-deploy-applet-design.md`: §1.3, §1.4, §2.4, §3.1, §3.6, §3.7, §3.9, §3.11–§3.14 and §4;
- `.superpowers/plans/2026-10-24-deploy-phase-3.md` (the engine as Phase 3 left it, the modules, the guards);
- every review section of `briefs/deploy-phase2-plan.md` and `briefs/deploy-phase3-plan.md`. Their rules hold here too, and §4.2 maps each one;
- the suite principles §4–§7 (risk classes, hand-offs, timeline, notifications), the query-lens design §5 (graded safety), and 02 §2.8 (the safety gate).

## Global constraints

- **Stay in lanes:** each PR lists its lane (§6). Contracts change only in PR 1.
- **Never on arrival:** `deploy.runSmokeChecks` opens the checks with a **Run** button and runs nothing until it is pressed (suite principles §5.1, SP5). A link to it opens the same view.
- **No secrets in records:** no record, event, log, notification, timeline entry or error carries a log line's secret, a heartbeat URL, a CI private key, a database password or a `.env` value. Ids and names only.
- **Remote output is untrusted:** every byte read from a Server (log lines, audit output, backup listings, check results) is bounded, parsed strictly, redacted before it is stored or shown, and rendered as text nodes.
- **Every privileged command** is one `sudo -n -- <argv>` from the allow-list (`changes/script.ts`), never a shell script run as root.

## Review focus

The inputs most likely to hurt a user, each owned by a PR and a test:
1. **A smoke check that writes:** a code snippet that saves a model, and SQL that is an `UPDATE`, a `CALL` or a `SELECT … FOR UPDATE`. Both are refused before they reach the database: `code`'s loader at `readOnly`, and `checkAppReads` for SQL. Owner: PR 2, `smoke.test.ts`.
2. **A secret in a log line:** a `.env` value, a bearer token or a `password=` in `laravel.log`. It is masked on the server (`mask.awk`, as `deploy_mask` does in `stage.sh`) and again in the core (`redactSecretShapes`) before any byte reaches a window. Owner: PR 4, `logs.test.ts`.
3. **A hostile log file:** a 2 GB line, a symlink from a log path to `/etc/shadow`, an ANSI escape, a flood. Owner: PR 4.
   - reads are capped per line and per second;
   - paths come only from a fixed list;
   - root reads only a regular file in a folder only root can write, so nobody can swap in a link between check and read;
   - control characters are stripped.
4. **A timer that leaks a credential:** dumps use socket or peer authentication only. A unit or script with a password in it is impossible by construction (no field takes one), and the plan refuses an engine without socket auth (`backupNeedsSocketAuth`). Owner: PR 7, `backup.test.ts`.
5. **The heartbeat URL:** never in a change set's text, diff, job log, approval hash or record. It goes over stdin into a root 0600 file, and the hash binds a salted digest. Owner: PR 9, `heartbeat.test.ts`.
6. **The CI key:** a forced command, no forwarding, no pty. It is handed over once and never stored. Owner: PR 10, `ci.test.ts`.
   - Its key can run only the installed deploy script, with one argument that must be a full SHA already on the recipe's branch.
   - The private key goes from the core to main's clipboard, never to a window (AGENTS.md: secrets never reach the renderer).
   - The workflow file is written only on the user's press, and never over a file {brand} didn't write.

## 1. C4 re-check against `dev`

### 1.1 What `dev` already has

| Item | On `dev` | Where |
|---|---|---|
| Hand-off `deploy.runSmokeChecks { deployId }` | provisional, `link:false`, no command | `contracts/src/handoffs.ts` |
| Health step after switch | yes: `healthCheck {url, expectStatus, timeoutSeconds}`, curl on the server | `runner/stage.sh` `deploy_health` |
| `code`'s server runner, `readOnly` level | yes: script on stdin, loader enforces read-only per driver | `core/src/applets/code/runners/server.ts`, `levels.ts` |
| Read-only SQL path | yes: `checkAppReads` (origin `app`), read-only sessions | `runtime/table/statements.ts`, `runtime/session-read-only.ts` |
| SSH port forwarding on a Server session | **no**: `SshSession` has `exec`, `spawn`, `close` only | `packages/ssh/src/types.ts` |
| A database connection reaching a server's DB | yes, through the connection's own `ssh.hops` | `runtime/connection-manager.ts`, `runtime/tunnel.ts` |
| Reading remote logs | only deploy's own run and job logs | `server.ts`, `jobs/jobs.ts` |
| Log paths {brand} writes | nginx `/var/log/nginx/<name>.{access,error}.log`; workers `/var/log/<exe>/<slug>/` (0750 root:appGroup) | templates, `areas/workers.ts` |
| Shared redactor | `redactTexts`, `redactSecretShapes` (linear), `isSecretField` | `core/src/util/redact.ts` |
| Probe | OS, load, memory, disk, privilege, PHP, four services, four tools; no sshd, ports or users | `core/src/servers/probe.ts` |
| sshd and user facts | only in provisioning: `SSHD_KEYWORDS`, users and NOPASSWD | `applets/deploy/provision/facts.ts` |
| systemd units | one: `<exe>-swap.service`; **no timers**; `MANAGED_PATH_PATTERNS` allows `*.service` only | `areas/provision/swap.ts`, `contracts/…/server.ts` |
| Backups | local `transfer.backup` only; deploy has none | `core/src/transfer/backup/` |
| Server secrets | `server_secrets` (login secrets); no other kind | `store/sqlite/server-secrets.ts` |
| Recipe approval | hash of structured fields, `program_approvals` | `recipe-approval.ts` |
| CI | nothing | — |

### 1.2 Gaps between the design and `dev`

1. **The database side of smoke checks can't use `servers.open`:** it gives no tunnel. The existing path is the database connection linked to the Project environment, with its own hops. Choice 3 and Q2 settle this.
2. **The recipe approval binds structured fields, not rendered text.** Smoke checks join it as fields (their exact code and SQL), which is the same binding the recipe's lines have. The `confirmProgram` box shows them verbatim.
3. **No timer support in the engine:** `MANAGED_PATH_PATTERNS`, the `templates.ts` area map, `UNITS` and `isSystemctl` all need `.timer`, managed scripts and the backups folder (PR 1, PR 7).
4. **Mode 0755 is allowed only for the TLS hook.** Backup scripts hold no secret, so they reuse 0755 root:root under one new pattern; no new mode (§3.4).
5. **The deploy user's keys on a provisioned Server live in root's `/etc/ssh/<exe>-keys/<user>`,** one plain key per line (`keysBody` refuses options). A CI key needs exactly one options form there (§3.6).
6. **The SQL side can't borrow the app's credentials:** they are `.env` values, which never leave the Server (DEPLOY-14). A database connection the user saved is the only source of credentials that keeps that rule.
7. **Suite principles §5.3 row 8 says `deploy.previewMigrations { siteId }`, but the contract has `{ deployId }`.** The spec edit below records the contract's shape.
8. **Deploy design §1.3 lists backups and monitoring as non-goals.** Phase 4 keeps the no-agent rule: everything runs from the user's own systemd.
9. **Deploy design §3.11 says no phase adds a host {brand} reaches.** Phase 4 keeps that: the heartbeat host is reached by the Server only.

### 1.3 Edits the coordinator applies to the spec

All in `docs/superpowers/specs/`.

1. **Deploy design §1.3, the last bullet:** replace it with "Monitoring dashboards, alerting rules, metrics history, cost views and an interactive terminal. These are later candidates (§2.4). Phase 4 adds server-side backup timers and heartbeats, both run by the Server's own systemd (§2.5)."
2. **Deploy design §2.4:** replace the paragraph with "Cost views from provider APIs. A three-way drift diff with adopt-into-repo. Branch previews on the user's server. Each needs its own design."
3. **Deploy design, a new §2.5 "Phase 4: after the deploy":** "Smoke checks (workflow 10's `code` and `database` half), log tailing across sources with deploy markers, a read-only security audit, server-side backup timers, heartbeats through a user-chosen check URL, and push-to-deploy through a generated CI workflow that runs the same server-side script. Design and order: the Phase 4 plan (`.superpowers/plans/2026-10-28-deploy-phase-4.md`) §3."
4. **Deploy design §3.11, after "Phase 3 adds …":** "Phase 4 adds the host of each heartbeat URL (https), reached by the Server's timers only; {brand} itself reaches no new host, and push-to-deploy adds none (the CI connects to the Server)."
5. **Deploy design §4.1, Server page bullet:** "Phase 4 adds **Audit**, **Backups** and **Heartbeats** tabs." **Target tab bullet, after "Phase 2 adds **Environment**…":** "Phase 4 adds **Smoke checks**, **Logs** and **CI**."
6. **Deploy design §6:** a Phase 4 table: 15.21 Contracts 2.35.0 (PR 1, L); 15.22 Smoke checks (PRs 2–3, M); 15.23 Logs (PRs 4–5, M); 15.24 Audit (PR 6, M); 15.25 Backup and heartbeat timers (PRs 7–9, M); 15.26 Push-to-deploy (PRs 10–11, M); 15.27 VM, e2e specs, manual checks and docs (PR 12, M).
7. **Suite principles §5.3 row 8:** `deploy.previewMigrations { siteId }` becomes `deploy.previewMigrations { deployId }` (the contract's shape).
8. **02-contracts §5.al** for 2.35.0, which the coordinator writes once PR 1 is open; in the deploy list (line ~1266), "`deploy.runSmokeChecks` stays provisional" becomes "`deploy.runSmokeChecks { deployId }` is final (2.35.0)".
9. **Requirements:** DEPLOY-38 to DEPLOY-43 (§8).

## 2. Builder's choices

1. **Smoke checks live in the project file,** beside the recipe, and join the recipe's approval: the `confirmProgram` box lists every snippet and query verbatim, and the approval is remembered per (environment, recipe hash), as the recipe's own is. A check never runs unapproved.
2. **Smoke checks run on the user's press, not by themselves** (the hand-off rule), with one opt-in: an environment's `smoke.afterDeploy: true` runs them right after a successful deploy, still under the approval (Q1).
3. **SQL checks use the database connection linked to the Project environment** (the link `code`'s Explain uses), opened with a read-only session and checked with `checkAppReads`. The connection reaches the Server's database through its own SSH hops and the user's saved credentials. A tunnel through `servers.open` would still need credentials, and the only ones on the Server are `.env` values, which never leave it (§1.2 item 6). No link means the check says so and offers **Link a connection** (the same picker as Explain). Q2 has the alternatives.
4. **`deploy` reaches `code` through a core seam,** `core/src/smoke/` (a registry), which `code` fills from `applets/code/smoke.ts`, as release gates are discovered. No applet imports another.
5. **Logs are read, never stored:** a bounded window and a follow stream, masked twice. Nothing is kept on disk or in the store.
6. **The audit is its own read-only script,** not a probe extension. The probe stays fast and sudo-free. The audit asks `sudo -n` for the parts that need root and reports `partial` without it.
7. **Backups dump with socket or peer authentication only.** The unit runs as root: MySQL and MariaDB use root's `unix_socket`, and Postgres runs `pg_dump` as `postgres` through `runuser` (peer auth). No password exists anywhere in the timer's files.
8. **Heartbeat URLs are written to the Server over stdin** into a root 0600 file. The ping runs as a throwaway user (`DynamicUser=yes`) that gets the file through `LoadCredential=`, so curl never runs as root. The core keeps the URL encrypted (`server_secrets`, key `heartbeat:<slug>`, as the brief asks) so a Server rebuilt from its plan can be given it again. It is never sent back to a window.
9. **Push-to-deploy installs a deploy script and a forced-command key on the Server.** The CI runs `ssh <deploy user>@host <sha>`; the forced command runs the script, which is the same stage script a {brand} deploy runs, rendered from the approved recipe. The private key goes to main's clipboard, never to a window (Q11).

## 3. Design

### 3.1 Smoke checks (DEPLOY-38, workflow 10)

#### 3.1.1 The project file

```jsonc
"deploy": {
  "recipe": { …,
    "smoke": {
      "checks": [
        { "id": "users", "name": "Users table answers", "kind": "sql", "sql": "select count(*) from users", "expect": "rows" },
        { "id": "queue", "name": "Queue config", "kind": "code", "code": "return config('queue.default');", "expect": "noException" }
      ]
    }
  },
  "environments": { "production": { "overrides": { "smoke": { "afterDeploy": true } } } }
}
```

- At most 20 checks. `id` matches `^[a-z][a-z0-9-]{0,39}$`, unique. `name` is 1–80 characters on one line.
- `code` is 1–4,000 characters, `sql` is 1–4,000 characters, with no control characters but newline and tab.
- `expect`:
  - code: `noException` (the default) or `truthy`;
  - sql: `rows` (the default), `noRows` or `scalar` with `{ op: 'eq'|'ne'|'gt'|'lt', value: string|number }`.
- The SQL and code are the user's text, run as written: no value is ever spliced into them.
- **Approval:** `recipeApprovalHash` gains `smoke` (the checks' ids, kinds, texts and expectations). A new or changed check reopens the `confirmProgram` box, which lists each check verbatim under "Smoke checks", and nothing runs before it is approved (`recipeNotApproved`).

#### 3.1.2 Running

- **Hand-off:** `deploy.runSmokeChecks { deployId }` (final, `link: true`) opens the deploy's run view at **Smoke checks**, with the list and **Run**. Nothing runs on arrival.
- **Run:** `deploy.smoke.run { deployId }` → `{ smokeRunId }`, event `deploy.smoke.changed`. The core:
  1. reads the deploy record. Only the environment's current release runs: `notCurrent` otherwise;
  2. requires the recipe approval for the smoke hash;
  3. runs the checks one at a time with a 30 s timeout each and 3 min in all; a failure doesn't stop the rest;
  4. records `deploy_smoke_runs` (id, deploy_id → deploy_runs ON DELETE CASCADE, started_at, finished_at, outcome `passed|failed|error`, results JSON), keeping the last 10 per environment.
- **Code checks** go through the seam (§3.1.3) to `code`'s server runner (`runners/server.ts`), with the target `{ kind: 'server', serverId, path: '<deploy path>/current' }` from the deploy environment, at `readOnly`.
  - The seam applies `code`'s own rules for a server run. The loader enforces read-only per driver (query-lens §5.2), and plain PHP fails closed (`readOnlyUnavailable`). That is a check `error`, never a run at another level.
  - `readOnly` asks for no confirmation in `code`. The recipe approval is the consent to these exact snippets.
- **SQL checks** go through the database connection linked to the Project environment, opened with a read-only session (`session-read-only.ts`). Each statement is checked with `checkAppReads` (`runtime/table/statements.ts`, as snapshots use it), so anything but a read is refused before it is sent, and nothing prompts. The first 100 rows at most are read; only the count and the first cell are kept.
- **Results:** `SmokeCheckResult { id, status: 'passed'|'failed'|'error'|'skipped', ms, detail }`.
  - `detail` is at most 500 characters: a count, a scalar, or an error's code and message.
  - It is redacted before it is stored: by `code`'s own redaction for code results (`applets/code/redact.ts`), then by `redactSecretShapes` for both kinds.
- **After a failure:** the run view offers **Roll back** (`deploy.rollback`, its own plan and approval, design §3.7) and **Investigate** (workflow 9). Nothing rolls back by itself. A notification says how many checks failed, with ids and names only.
- **After a deploy:** with `smoke.afterDeploy`, a successful deploy starts a smoke run once its `health` step passed, under the same approval. The deploy stays `succeeded` whatever the checks say; the smoke run has its own outcome and timeline entry (`TIMELINE_KINDS += smoke`).

#### 3.1.3 The seam

- **`core/src/smoke/registry.ts`:** `SmokeRunners { code?: SmokeCodeRunner }`, discovered from `core/src/applets/*/smoke.ts` at build time, as `core/src/gates/` finds `applets/*/release-gate.ts`.
- `SmokeCodeRunner.run({ serverId, path, code, timeoutSeconds, origin, signal }) → { ok: true, value: JsonPreview } | { ok: false, reason, message }`, always at `readOnly`.
- `code` implements it in `applets/code/smoke.ts` (a lane amendment, Q14). Without it, code checks are `skipped` with `codeUnavailable`.

### 3.2 Log tailing (DEPLOY-39)

- **Sources** (`DEPLOY_LOG_SOURCES`), resolved by the core from the environment, never from a path a window sends:
  - `app`: `<path>/current/storage/logs/laravel.log`, or the newest `laravel-YYYY-MM-DD.log`;
  - `nginxAccess`, `nginxError`: the site's own `/var/log/nginx/<name>.{access,error}.log` (`{{name}}` in `templates/nginx-site.conf`);
  - `phpFpm`: `/var/log/php<ver>-fpm.log` for the site's PHP version;
  - `worker:<name>`: `/var/log/<exe>/<slug>/<name>.log` (`areas/workers.ts`).
- **Reading, each source by the least-privileged user that can:**
  - the app log as the deploy login. A link there leads only to what that login can already read;
  - the others as root, with `sudo -n -- tail -c <N> -- <path>` and `sudo -n -- timeout 1800 tail -n 0 -F -- <path>`, two new shapes in the allow-list whose path must match the source list exactly.
  - Before a root read, `sudo -n -- stat -c '%F %U %a' -- <folder> <path>` (a third shape) checks that the file is a regular file, not a link, and that its folder is root's and writable by root only. Then nobody but root can swap the file for a link to `/etc/shadow` between the check and the read. Otherwise the source is `unavailable: unsafeLogPath`.
  - Without sudo, the root sources are `unavailable: sudoRequired`, and the app log still works.
- **Bounds:**
  - the first read is the last 256 KiB of each source;
  - lines over 4 KiB are cut with `…`;
  - a follow sends at most 64 KiB per second per source, and drops past that with a `dropped` count;
  - at most 4 sources followed per window;
  - a follow stops when its window closes, on `unfollow`, or after 30 minutes (`timeout 1800`; **Keep following** starts a new one).
- **Redaction:** on the Server, each read is piped through `mask.awk` with the values of secret-looking keys in `shared/.env`, as `deploy_mask` does in `stage.sh` (values never leave the Server). The pipe runs in the deploy login's shell, never as root. In the core, `redactSecretShapes` (`util/redact.ts`) runs over every line, and control characters but tab are stripped.
- **Deploy markers:** the view interleaves `history.jsonl` entries (deploy and rollback start and finish, release id and SHA) by time as marker rows. They are read from the Server, not from local records, so CI deploys show too.
- **Contract:**
  - `deploy.logs.sources { projectId, environmentKey }` → `DeployLogSource[]` (`{ id, label, available, reason? }`);
  - `deploy.logs.read { …, source, before? }` → `{ lines, nextBefore, truncated }`;
  - `deploy.logs.follow` / `unfollow` and event `deploy.logs.lines` (origin-routed).
- Nothing is stored. Egress is unchanged: the same SSH session.

### 3.3 The read-only security audit (DEPLOY-40)

- **`deploy.audit.run { serverId }`** runs one read-only script (`servers/audit.ts`, beside the probe). It uses `sudo -n` per command where root is needed, never a root shell.
  - `sshd -T` (the subset of `SSHD_KEYWORDS` plus `port`, `x11forwarding`, `maxauthtries`);
  - ufw's state and rules (the firewall area's reader), and whether nftables or iptables hold rules {brand} doesn't manage;
  - unattended upgrades (`dpkg-query` and `apt-config dump` for the periodic keys);
  - users with sudo (`getent group sudo admin wheel`, and NOPASSWD from `sudo -n -l -U` as root, as `provision/facts.ts` reads it), listing names only;
  - listening sockets (`ss -Hltnu`, local address, port and protocol; process names only with root);
  - `/var/run/reboot-required`;
  - fail2ban active;
  - the count of pending security updates (`apt-get -s dist-upgrade` filtered to `-security`).
- **Bounds:** 64 KiB of output in all, strict parsers, unknown lines ignored.
- **Findings:** `ServerAuditFinding { id, severity: 'high'|'medium'|'low'|'info', title, detail, fix? }`, from fixed ids (`AUDIT_FINDINGS`):
  - `passwordLogin`, `rootLogin`, `firewallOff`, `openPort`, `noUnattendedUpgrades`, `sudoNoPassword`, `rebootRequired`, `securityUpdates`, `noFail2ban`, `foreignFirewall`.
  - `fix` names a provision module and the profile fields to set (e.g. the `ssh` module with root login off). **Fix** opens the Provision tab with those fields set, and the user reviews and applies through the Phase 3 flow. The audit never changes anything.
- **Results:** `partial: true` lists what needed sudo. The last audit per Server is kept (`server_audits`, one row, findings JSON, no output). Remote text in `detail` is capped at 200 characters and shown as text.

### 3.4 Backup timers (DEPLOY-41)

- **A new change-set area `backup`** with steps `install`, `remove`, `runNow`. A request names:
  - `{ slug, engine: 'mysql'|'mariadb'|'postgresql', database, schedule, keep }`;
  - `database` matches `^[A-Za-z0-9_]{1,64}$`;
  - `schedule` is one of `hourly`, `daily`, or `daily at HH:MM`;
  - `keep` is 1–90 files.
- **Rendered files** (all root:root):
  - `/etc/systemd/system/<exe>-backup-<slug>.service` (0644):
    - `Type=oneshot`, `User=root`;
    - `ExecStart=/usr/local/lib/<exe>/backup-<slug>.sh`;
    - hardening: `Nice=10`, `IOSchedulingClass=idle`, `PrivateTmp=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `NoNewPrivileges=yes`, `ReadWritePaths=/var/backups/<exe>/<slug>`;
    - with a heartbeat attached (§3.5): `OnSuccess=<exe>-heartbeat-<slug>.service` and `OnFailure=<exe>-heartbeat-<slug>-fail.service` (systemd 249+; Ubuntu 24.04 has 255);
  - `/etc/systemd/system/<exe>-backup-<slug>.timer` (0644): `OnCalendar=…`, `Persistent=true`, `RandomizedDelaySec=10min`;
  - `/usr/local/lib/<exe>/backup-<slug>.sh` (0755, the mode the TLS hook has; it holds no secret):
    - `set -Eeuo pipefail`, `umask 077`;
    - the dump: `mysqldump --single-transaction` over root's socket, or `runuser -u postgres -- pg_dump` (peer auth), piped to `gzip` into a temporary name, then renamed;
    - retention: `find … -name '<database>-*.sql.gz'` keeping the newest `keep`.
    - Every value is checked against its format at render, and refused (`unsafeValue`) rather than escaped.
  - The folder `/var/backups/<exe>/<slug>/`: root, 0700. Dumps are 0600.
- **Commands** (allow-listed): `systemctl daemon-reload`, `systemctl enable --now <exe>-backup-<slug>.timer`, `systemctl disable --now …`, `systemctl start <exe>-backup-<slug>.service` (Run now), `install -d -m 0755 -- /usr/local/lib/<exe>` and `install -d -m 0700 -- /var/backups/<exe>/<slug>`.
- **Plan checks:**
  - the engine is installed and active (probe);
  - the dump tool exists;
  - socket auth works, by a read-only `sudo -n -- mysql -e 'select 1'` or `sudo -n -u postgres -- psql -Atc 'select 1'`, else `backupNeedsSocketAuth`;
  - the database exists;
  - free disk exceeds the last dump's size times two (warning).
- **Undo** is the Phase 2 job revert, plus `disable --now` on remove. Dumps already written stay; removing them is a separate, typed `backup remove { purge: true }` (destructive rung).
- **Listing:** `deploy.backups.list { serverId, slug }` returns names, sizes and times via `sudo -n -- find … -printf` (allow-listed, fixed path). Restore is out of scope (Q8).

### 3.5 Heartbeats (DEPLOY-42)

- **A new area `heartbeat`,** steps `install` and `remove`:
  - `{ slug, url, every?: 5|10|15|30|60 minutes, after?: { backup: slug } }`;
  - `url` is https only, at most 2,048 characters, no userinfo, no fragment;
  - an IP-literal host is refused unless the user ticks **It's on my network** (Q10).
- **Rendered:**
  - `/etc/<exe>/heartbeat-<slug>.conf` (root 0600): one curl config line, `url = "<url>"`. With `after`, also `heartbeat-<slug>-fail.conf` with `<url>/fail` (Healthchecks.io's failure ping; another service can ignore it).
    - They are never a `PlannedFile` with a body, so they never appear in a diff, a job log or the stored change set (`[secret]`).
    - Before the job starts, the core writes each over the session's stdin with two allow-listed commands: `sudo -n -- install -m 0600 -o root -g root /dev/null <conf>`, then `sudo -n -- tee <conf>` with stdout dropped. Nothing touches the run folder.
    - The job's `verify` step checks each file exists, is root's and is 0600. Revert and remove delete them.
  - `<exe>-heartbeat-<slug>.service` (and `…-fail.service`), `Type=oneshot`:
    - `DynamicUser=yes`, `LoadCredential=ping:/etc/<exe>/heartbeat-<slug>.conf`;
    - `ExecStart=/usr/bin/curl --proto =https --proto-redir =https -fsS -m 10 --retry 3 --config ${CREDENTIALS_DIRECTORY}/ping`;
    - the hardening of §3.4.
  - With `every`, a `.timer`. With `after`, the backup unit's `OnSuccess=`/`OnFailure=` lines (§3.4).
- **The secret:** the core encrypts the URL when the plan is made (`secrets.encrypt`) and keeps it in `server_secrets` (key `heartbeat:<slug>`). It is never returned to a window: the form shows `•••• set`, with **Replace**. The change set's hash binds `sha256(salt ‖ url)` with the salt kept in the core, so approval covers the exact URL without holding it. `url` must not contain `"`, `\` or a control character, so the config line can't be broken out of.
- **Egress:** the plan's "The server will reach" line names the URL's host. {brand} itself never calls the URL, so the egress ledger gains nothing. **Send a test ping** runs `systemctl start <exe>-heartbeat-<slug>.service` on the Server. If {brand} ever pings it itself, that needs an `EgressSource` kind and a ledger row first.

### 3.6 Push-to-deploy (DEPLOY-43)

- **The script, on the Server as the deploy user:** `<home>/.<exe>/ci/deploy-<env>.sh` (0700, the absolute home from the probe), written by the deploy user's own session, as deploys write today. It is rendered from the approved recipe: the same stage script as a {brand} deploy (`buildStageScript`).
  - It reads `$SSH_ORIGINAL_COMMAND`, which must be exactly a full lowercase SHA (`^[0-9a-f]{40}$|^[0-9a-f]{64}$`). After the fetch, it refuses a commit that isn't on the recipe's branch (`git merge-base --is-ancestor <sha> origin/<branch>`). Anything else exits 2.
  - It takes the same deploy lock, so a CI deploy and a {brand} deploy never overlap. Its `history.jsonl` line says `"by":"ci"`, and {brand} shows it like any deploy.
  - `deploy.ci.status` compares the installed script with the current recipe's render and says `stale` with **Update** when the recipe changed.
- **The key line,** where sshd reads the deploy user's keys:
  - on a Server {brand} provisioned, root's `/etc/ssh/<exe>-keys/<user>`, through the change-set engine (the `user` module's `keysBody` accepts exactly this one options form);
  - otherwise the deploy user's `~/.ssh/authorized_keys`, through its own session (root writes nothing under a home, DEPLOY-37);
  - the line: `command="<home>/.<exe>/ci/deploy-<env>.sh",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty,no-user-rc ssh-ed25519 <key> <exe>-ci-<env>`, matched by a fixed pattern (`SshCiKeyLineSchema`).
  - A deploy user with sudo gets the existing `deployUserSudo` warning. The forced command still limits the key to the script.
- **The CI secret:** one, `<EXE>_DEPLOY_KEY` (the ed25519 private key; `<EXE>` is `brand.executableName` upper-cased).
  - The dialog recommends a GitHub **environment** secret, on an environment named after the {brand} environment, limited to the recipe's branch by a deployment-branch rule. Then only workflow runs on that branch can read it.
  - On the Server it can deploy only a commit already on that branch.
  - The host key in the workflow is public, not a secret.
- **The key pair:** generated in the core (ed25519, `node:crypto`), written in OpenSSH's own unencrypted `openssh-key-v1` format, which every OpenSSH client reads (PR 10 proves it with `ssh-keygen -y -f`). Unlike the Phase 2 repository key (`repo-key.ts`, made by `ssh-keygen` on the Server), this private key must leave the Server's reach, so it is never made there. The core hands the private key once to main's clipboard (`main.copySecret`, which clears it after 60 s if unchanged), never to a window, then drops it. The window shows the fingerprint and the secret's name. The core keeps only the public key and its fingerprint. **Rotate** replaces the line and hands over a new key; **Revoke** removes the line.
- **The workflow file:** `.github/workflows/<exe>-deploy-<env>.yml` (GitLab CI: Q13).
  - It is written into the local Project folder only when the user presses **Write workflow file**: atomically, under the folder the core already resolves for the Project, and never over a file without {brand}'s header. The user commits it.
  - Its contents: on push to the branch, `ssh -o StrictHostKeyChecking=yes -o UserKnownHostsFile=<pinned> <user>@<host> "$GITHUB_SHA"`, with the Server's trusted host key pinned in the file. The workflow is the CI's, so jump hosts are out: a Server behind one says `ciNeedsDirectSsh`.
- **The gate:** a CI deploy can't ask {brand}'s release gate. The dialog says so, and suggests the CI's own required checks (`needs:` on the QA workflow, or branch protection) (Q12).
- **Approval:** installing, updating or rotating is a change at the `deploy` rung, bound to the rendered script, the key line and the workflow text.

## 4. Security

### 4.1 The checklist per PR

| PR | 1 IPC | 2 Window | 3 URL | 4 HTML | 5 SQL | 6 Shell/SSH | 7 Paths | 8 Untrusted input | 9 Secrets | 10 Deps |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 Contract | — | — | — | — | — | — | — | every new params schema bounded | a test that no result, event or record schema carries the heartbeat URL or a private key | — |
| 2 Smoke core | — | — | — | — | `checkAppReads`, read-only session; code at `readOnly` | code runner as today; no new shell | — | results capped and redacted | no `.env` value in details | — |
| 3 Smoke UI | — | — | — | text nodes | — | — | — | details as text | — | — |
| 4 Logs core | — | — | — | — | — | `tail`, `timeout tail` and `stat` shapes, fixed paths; `mask.awk` in the login's shell, never as root | paths from the source list only; root reads only in a root-only folder, never through a link | 4 KiB lines, 64 KiB/s, control chars stripped | masked twice | — |
| 5 Logs UI | — | — | — | text nodes, no ANSI | — | — | — | bounded buffer | — | — |
| 6 Audit | — | — | — | text nodes | — | `sudo -n` per read command, allow-listed | — | 64 KiB, strict parsers | names only | — |
| 7 Timers | — | — | — | — | dumps by socket/peer auth only | new `systemctl`/`install` shapes; scripts 0755 root, no secret in them | `MANAGED_PATH_PATTERNS` for `.timer`, scripts, backups folder | values per format | no credential field exists | — |
| 8 Backups UI | — | — | — | text nodes | — | — | — | listing as text | — | — |
| 9 Heartbeats | — | — | https only, no userinfo, no `"`/`\`; never opened by {brand} | — | — | stdin into a 0600 file; curl as a `DynamicUser` | `/etc/<exe>/heartbeat-*.conf` | URL checked per format | encrypted; salted digest in the hash; never echoed | — |
| 10 Push-to-deploy core | `main.copySecret`: main checks a string ≤ 4 KiB, clears it after 60 s | — | — | — | — | forced command, SHA on the branch only | workflow written atomically under the Project folder, header-checked | `$SSH_ORIGINAL_COMMAND` strict | private key to main's clipboard once, never to a window or the store | — |
| 11 Push-to-deploy UI | — | — | `openExternal` for the CI docs only | text nodes | — | — | — | — | the window sees the fingerprint and the secret's name only | — |
| 12 VM, e2e, docs | — | — | — | — | — | — | — | — | test keys under `test/vm/.state` only | — |

### 4.2 The Phase 2 and 3 rules, applied here

| Rule | Here |
|---|---|
| Managed files root:root, 0644 or 0755 (design §3.13) | units and timers 0644; backup scripts 0755 under one new pattern, no new mode (PR 7) |
| Programs allow-listed by exact argv; never `bash`, `sh` or `env` as root | new shapes: `systemctl` for `<exe>-backup-*`/`<exe>-heartbeat-*` units, `tail`, `timeout tail` and `stat` for the log sources, `find -printf` for one folder, the socket-auth probes, `install`/`tee` for the heartbeat file (PRs 4, 6, 7, 9) |
| Values checked per format, refused (`unsafeValue`), never escaped | database, schedule, keep, slug, URL, SHA, key line (PRs 7, 9, 10) |
| Approval bound to what was rendered (#292 B1) | smoke checks join the recipe hash; timers through the change-set hash; CI through its rendered script, key line and workflow |
| A binary run as root is root's and not a link (#343) | the backup script and `/usr/local/lib/<exe>/` are checked by `verify` before the timer is enabled; the rest are the distribution's |
| Never a root step under `/var/www/<site>` or a home (DEPLOY-37) | the app log is read as the deploy login; CI files under the home are written by the deploy user's own session |
| Lockout guards (firewall and sshd) | not touched: Phase 4 changes no firewall or sshd setting; the audit only opens the guarded modules |
| No secrets in records, logs or errors | heartbeat URL and CI key never in a record, log, hash or error; ids and names only |
| `sudo -n --` per command (design §3.13) | everywhere; `sudoRequired` without it |
| Remote output untrusted, masked and capped | logs, audit output, listings and check results bounded, redacted, shown as text |
| Logs 0750/0640, root's folders | backups folder 0700, dumps 0600; no new world-readable file |
| Run folder protections (#273 B1) | unchanged: jobs as Phase 2; the heartbeat file never touches the run folder |
| A gate only raises the rung | smoke results never lower a rung; CI deploys say the gate doesn't apply |
| A link or re-attach never starts anything | `deploy.runSmokeChecks` opens the view only |
| `test/vm` stays out of `pnpm test` | PR 12's VM cases live under `packages/core/test/vm/` |

## 5. Contract items (2.35.0, 02 §5.al)

### 5.1 Project file
- `DeploySmokeCheckSchema` and `DeploySmokeSchema` (`checks`, at most 20), in the recipe. `afterDeploy?: boolean` sits in `overrides`.

### 5.2 Methods and events
- `deploy.smoke.run { deployId }` → `{ smokeRunId }`; `deploy.smoke.get { smokeRunId }`; `deploy.smoke.list { projectId, environmentKey }` (at most 10). Event `deploy.smoke.changed` (broadcast).
- `deploy.logs.sources`, `deploy.logs.read`, `deploy.logs.follow`, `deploy.logs.unfollow`. Event `deploy.logs.lines` (origin).
- `deploy.audit.run { serverId }` → `ServerAudit`; `deploy.audit.last { serverId }`.
- `deploy.backups.list { serverId, slug }`.
- `deploy.ci.status { projectId, environmentKey }`, `deploy.ci.plan`, `deploy.ci.apply` (returns the fingerprint; the private key goes to `main.copySecret`), `deploy.ci.writeWorkflow { projectId, environmentKey }` (the path is the core's), and `deploy.ci.revoke`.
- `main.copySecret { text }` (core to main, as `main.confirmProgram` is): text ≤ 4 KiB, cleared after 60 s if the clipboard still holds it. Its result says only `copied`.

### 5.3 Change sets
- `SERVER_AREAS += backup, heartbeat`, with strict step unions. The heartbeat request's `url` is write-only: no change set, result or record schema has it.
- `MANAGED_PATH_PATTERNS +=` `/etc/systemd/system/<exe>-*.timer`, `/usr/local/lib/<exe>/backup-*.sh` and `/etc/<exe>/heartbeat-*.conf`, plus the folder pattern `/var/backups/<exe>/*`.
- `SshCiKeyLineSchema`: the one options form of §3.6, an `ssh-ed25519` key, the `<exe>-ci-<env>` comment.

### 5.4 Elsewhere
- `deploy.runSmokeChecks` final, `link: true`.
- `TIMELINE_KINDS += smoke`.
- `ServerSecretKey += heartbeat:<slug>`.
- `DEPLOY_SERVER_REASONS += backupNeedsSocketAuth, heartbeatUrlInvalid, ciNeedsDirectSsh`.
- `SMOKE_REASONS` (`notCurrent`, `recipeNotApproved`, `notLinked`, `codeUnavailable`, `readOnlyUnavailable`, `timeout`), `AUDIT_FINDINGS`, `DEPLOY_LOG_SOURCES` and their reasons (`sudoRequired`, `unsafeLogPath`, `missing`).
- Mock scenarios `smoke-1` (one failing check), `logs-1`, `audit-1` and `backup-1`.
- **Every id is bounded 1–256.** A contract test walks every new result, event and record schema and fails on a field that could carry the heartbeat URL or a private key.

## 6. PRs in order

```
PR 1 contract ─┬─► PR 2 smoke core ─► PR 3 smoke UI
               ├─► PR 4 logs core ─► PR 5 logs UI
               ├─► PR 6 audit (core + UI)
               ├─► PR 7 timers in the engine, backups ─► PR 8 backups UI ─► PR 9 heartbeats
               └─► PR 10 push-to-deploy core ─► PR 11 push-to-deploy UI
PR 12 VM scenarios, e2e specs, manual checks, docs: after PRs 2–11
```

Waves (at most four workers): PR 1 alone; then PRs 2, 4, 6 and 7; then PRs 3, 5, 8 and 10; then PRs 9 and 11; then PR 12.

**Waits on other applets:** PR 2's code checks need `code`'s seam (`applets/code/smoke.ts`, a lane amendment, Q14); its SQL checks use the database runtime as it is. PR 6's **Fix** opens the Provision tab, which is on `dev`. Nothing waits on `review` or `sites`.

### PR 1 — Contract 2.35.0, the mock and the contract cases — L
Title: `feat(contracts): deploy Phase 4 (2.35.0, DEPLOY-38 to DEPLOY-43)`. Lane: `packages/contracts`, `packages/mock-core`, core stubs (`pendingHandlers`), `test/contract/deploy.contract.ts`.
- [ ] Tests first: schema bounds, the secret-name test, the mock's scenarios, one contract case per method (`mockOnly` until its PR).
- [ ] §5.

### PR 2 — Smoke checks in the core — M
Title: `feat(deploy): smoke checks after a deploy, read-only through code and the database (DEPLOY-38)`. Lane: `core/src/applets/deploy/smoke/**`, `core/src/smoke/**`, `core/src/applets/code/smoke.ts` (amendment), the recipe approval hash, migration (the next free number) for `deploy_smoke_runs`.
- [ ] Tests first: review focus 1; the approval gate; `notCurrent`; timeouts; redaction; `afterDeploy`; no rollback by itself.

### PR 3 — Smoke checks UI — M
Lane: `packages/app/src/applets/deploy/features/deploys/**` (Smoke checks sub-tab, run view section), locale.
- [ ] Tests first: Run on press only, results as text, Roll back opens the rollback flow, the hand-off opens without running.

### PR 4 — Logs in the core — M
Title: `feat(deploy): read and follow the app, nginx, PHP-FPM and worker logs with deploy markers (DEPLOY-39)`. Lane: `core/src/applets/deploy/logs/**`, `changes/script.ts` (the `tail` and `stat` shapes).
- [ ] Tests first: review focus 2 and 3; the source list; markers from `history.jsonl`; follow bounds and cleanup.

### PR 5 — Logs UI — M
Lane: the target tab's **Logs**, locale.
- [ ] Tests first: sources, follow, markers, text-only rendering, the dropped counter.

### PR 6 — The audit — M
Title: `feat(deploy): a read-only security audit with fixes through the provision modules (DEPLOY-40)`. Lane: `core/src/servers/audit.ts`, `core/src/applets/deploy/audit/**`, the Server page's **Audit** tab, migration for `server_audits`.
- [ ] Tests first: each finding from canned output; `partial` without sudo; bounds; Fix opens Provision pre-filled and applies nothing.

### PR 7 — Timers in the engine, and backups — M
Title: `feat(deploy): backup timers through the change-set engine (DEPLOY-41)`. Lane: `changes/areas/backup.ts`, `changes/templates/*`, `changes/script.ts`, `templates.ts`.
- [ ] Tests first: review focus 4; rendered units; per-format refusals; socket-auth check; Undo; Run now; the listing.

### PR 8 — Backups UI — S
Lane: the Server page's **Backups** tab, locale.
- [ ] Tests first: the form refuses each bad value inline; plan, approve and Undo through the change-set dialog; Run now; the listing as text.

### PR 9 — Heartbeats — M
Title: `feat(deploy): heartbeats pinged by the server's own timers (DEPLOY-42)`. Lane: `changes/areas/heartbeat.ts`, the secret write before the job (`jobs/`), `changes/script.ts` (the `install`/`tee` shapes), the **Heartbeats** tab.
- [ ] Tests first: review focus 5; URL checks; the fail ping after a backup; Replace; the egress line.

### PR 10 — Push-to-deploy in the core — M
Title: `feat(deploy): push-to-deploy through a generated CI workflow (DEPLOY-43)`. Lane: `core/src/applets/deploy/ci/**`, `areas/provision/user.ts` (`keysBody`), `stage.sh` (`by`), main's `main.copySecret` (`apps/desktop/src/main/`).
- [ ] Tests first: review focus 6; the key line and where it goes (provisioned or not); SHA-only argument, and a SHA off the branch refused; the key parses with `ssh-keygen -y -f`; it reaches `main.copySecret` once and no result, record or log; workflow never over a foreign file; `stale`; rotate and revoke.

### PR 11 — Push-to-deploy UI — S
Lane: the target tab's **CI** panel, locale.
- [ ] Tests first: **Copy deploy key** shows the fingerprint and the secret's name, never the key; **Write workflow file** says the path and writes nothing before the press; `stale` offers Update; the gate note.

### PR 12 — VM scenarios, e2e specs, manual checks, docs — M
Lane: `packages/core/test/vm/**` (timers, audit, logs on 24.04 and 26.04), `e2e/specs/deploy-phase4.spec.ts` (written, not run), `e2e/manual-checks.yaml`, the deploy README files.

## 7. Questions

The build uses the defaults unless told otherwise.

| # | Question | Default |
|---|---|---|
| Q1 | Run smoke checks automatically after a deploy? | **Only with the environment's `smoke.afterDeploy: true`**; else on the user's press |
| Q2 | How does SQL reach the Server's database? | **The database connection linked to the Project environment (its own SSH hops and saved credentials), read-only.** Alternatives: a tunnel through `servers.open` (needs `forwardOut` in `@suite/ssh` and credentials {brand} doesn't have), or SQL run by `code` as `DB::select` at `readOnly` (the app's own credentials, but `code`'s safety instead of the gate's) |
| Q3 | Smoke checks per environment or per recipe? | **Per recipe, with `afterDeploy` per environment** |
| Q4 | Keep smoke runs how long? | **The last 10 per environment** |
| Q5 | Logs with sudo for nginx, PHP-FPM and workers, or only what the deploy login can read? | **`sudo -n` per read for root's logs, in root-only folders; `sudoRequired` without it** |
| Q6 | The audit on demand, or on every Server page open? | **On demand (Run audit), the last result kept** |
| Q7 | Which dumps? | **MySQL, MariaDB and Postgres by socket or peer auth; SQLite later** |
| Q8 | Restore from a server backup? | **Out of scope** (destructive; `transfer.restore` exists locally) |
| Q9 | Backup retention by count or by days? | **By count (1–90 files)** |
| Q10 | Heartbeat URLs to private IPs? | **Refused unless "It's on my network" is ticked** |
| Q11 | The brief says the CI private key is shown once. Show it in the window, or copy it from main without the window seeing it? | **Main's clipboard, cleared after 60 s** (AGENTS.md: secrets never reach the renderer); the window shows the fingerprint |
| Q12 | How does a CI deploy respect the review gate? | **Through the CI's own required checks; the dialog says {brand}'s gate doesn't apply** |
| Q13 | Which CI first? | **GitHub Actions; GitLab CI later** (a second template and its own secret wording) |
| Q14 | Lane amendments: PR 2 into `code` (`applets/code/smoke.ts`); PRs 4, 6, 7 and 9 into `changes/script.ts` and `templates.ts`; PR 6 into `core/src/servers/`; PR 10 into `areas/provision/user.ts` (`keysBody`) and main (`main.copySecret`)? | **Approve** |
| Q15 | Requirement ids DEPLOY-38 to DEPLOY-43, and WPs 15.21–15.27 (§1.3 item 6)? | **Approve** |

## 8. Requirement coverage

| Id | Requirement | PRs | Unit/contract | Browser | Integration/VM/e2e |
|---|---|---|---|---|---|
| DEPLOY-38 | Smoke checks, read-only, approved, never roll back by themselves | 1, 2, 3 | `smoke.test.ts`, contract | smoke view | e2e: a failing check offers rollback |
| DEPLOY-39 | Logs across sources with deploy markers, bounded and redacted | 1, 4, 5 | `logs.test.ts` | logs view | VM: nginx and app logs, markers |
| DEPLOY-40 | Read-only audit with fixes through modules | 1, 6 | `audit.test.ts` | audit tab | VM: findings on a fresh and a provisioned server |
| DEPLOY-41 | Backup timers through the engine, no credentials | 1, 7, 8 | `backup.test.ts` | backups tab | VM: timer fires, dump kept, retention |
| DEPLOY-42 | Heartbeats from the server, URL secret | 1, 9 | `heartbeat.test.ts` | heartbeats tab | VM: ping to a local test endpoint |
| DEPLOY-43 | Push-to-deploy with a forced-command key | 1, 10, 11 | `ci.test.ts` | CI panel | VM: forced command refuses anything but a SHA |

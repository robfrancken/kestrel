# Provisioning VMs

Two throwaway Multipass VMs, Ubuntu 24.04 and 26.04, for the deploy tests that need systemd, sshd and ufw: provisioning (deploy Phase 3 plan §6, PR 9), then backup timers, heartbeats, the audit, logs and push-to-deploy's forced command (deploy Phase 4 plan §6, PRs 10 and 12). They run only on a machine with Multipass, never in `pnpm test` or the daily dev run.

```bash
pnpm test:vm:up      # launch both VMs with a fresh test key and password (refuses if either exists)
pnpm test:vm         # the VM tests, against the running VMs
pnpm test:vm test/vm/logs.vm.test.ts   # only the files named
pnpm test:vm:status  # each VM's state and address
pnpm test:vm:down    # delete and purge both VMs, then this run's key and password
```

Needs [Multipass](https://canonical.com/multipass), bash, `ssh-keygen` and Node (to read `packages/brand/brand.json`), on macOS or Linux. Without Multipass, every script stops with `multipass not found` and changes nothing.

## The VMs

| VM              | Image   | Size                             |
| --------------- | ------- | -------------------------------- |
| `<exe>-vm-2404` | `24.04` | 2 CPUs, 2 GiB memory, 12 GB disk |
| `<exe>-vm-2604` | `26.04` | 2 CPUs, 2 GiB memory, 12 GB disk |

`<exe>` is `executableName` from `packages/brand/brand.json`. If Multipass doesn't know an image yet, `multipass find` lists the ones it has.

**A Rocky Linux 9 VM, for dnf** (server observability, item 6), is launched only when `SUITE_VM_ROCKY_IMAGE` names a Rocky Linux 9 GenericCloud image Multipass can launch: a URL, or a `file://` path to one you downloaded. It is `<exe>-vm-rocky9`, the same size, with release `rocky9` in `vms.json`. Its cloud-init (`cloud-init-rocky.yaml`) is the same without the `ubuntu` user, which Rocky's image doesn't have. `down` and `status` cover it whether or not the variable is set. `packages/core/test/vm/monitor-dnf.vm.test.ts` runs only when it is there: updates pinned to the NEVRA dnf offers, a newer build after the plan stopping the job, and a reboot planned while other areas still refuse the system.

`up` gives both VMs the same cloud-init, rendered per run:

- **root logs in with the run's test key** (`disable_root: false`), as on a fresh VPS;
- **`ssh_pwauth: true`**, so cloud-init writes `/etc/ssh/sshd_config.d/50-cloud-init.conf` with `PasswordAuthentication yes`, as many cloud images do. Provisioning has to win over that file (the plan's review focus 1);
- **root and `ubuntu` get the run's password.** Ubuntu's sshd refuses root's password by default (`PermitRootLogin prohibit-password`), so a test that proves password login over SSH works, or no longer works, logs in as `ubuntu`.

## This run's state

Everything a run generates is in `test/vm/.state/`: a folder only you can read (0700), each file 0600, ignored by git. `down` removes it, and the next `up` makes new ones. Never commit any of it.

| File                        | What it is                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------- |
| `id_ed25519`, `.pub`        | The run's test key, from `ssh-keygen -f` here, with no passphrase                  |
| `root-password`             | The run's password for root and `ubuntu`: 32 hex characters from `/dev/urandom`    |
| `cloud-init.yaml`           | The user-data both VMs were launched with                                          |
| `vms.json`                  | `{ "vms": [{ "name", "release", "address" }] }`, for the tests                     |
| `ssh_config`, `known_hosts` | `ssh -F test/vm/.state/ssh_config <exe>-vm-2404` logs in as root with the test key |

Nothing reads or writes `~/.ssh`. The key is made at its own path. `ssh -F` skips `~/.ssh/config`, and the hosts' keys go to the state folder's own `known_hosts`. No real key is offered (`IdentitiesOnly yes`).

`pnpm test:vm` checks that both VMs are running, sets `SUITE_VM_STATE` to the state folder, and runs the Vitest files under `packages/core/test/vm/` on their own, one file at a time, since they all work on the same two VMs: `provision.vm.test.ts` first, then the rest. With file paths, it runs only those. `pnpm test` leaves `test/vm/` out unless `SUITE_VM_STATE` is set (vitest.config.ts), and the tests skip themselves without it.

`down` deletes and purges the two VMs by name (`multipass delete --purge <name>`), and no other VM. It never runs `multipass purge`, which would purge every deleted VM on the machine.

## The tests

`packages/core/test/vm/provision.vm.test.ts` runs each VM through its scenarios in order, each building on what the one before left. A whole run takes about an hour.

**24.04:**

1. The audit of the VM as cloud-init leaves it finds password login and the firewall off (DEPLOY-40).
2. A guard that can't be proved reverts and changes nothing:
   - UsePAM off, so the locked deploy user can't log in by key;
   - keys this machine doesn't hold.
3. The core dies during the ssh guard: password login works again within 130 s.
4. A whole provision, then over SSH:
   - password login is refused;
   - root and the deploy user log in by key;
   - `sshd -T` shows the hardened values;
   - ufw is active with SSH, 80 and 443;
   - swap is on, and the time zone and NTP are set;
   - PHP-FPM, `composer --version` and `node --version` work;
   - MySQL answers by socket;
   - `apt-config dump` shows the periodic settings and the origins.
5. A second plan with nothing to apply.
6. A drop-in that sorts first and turns password login back on: the plan refuses it.

**26.04:**

1. sudo-rs and uutils against the commands the core runs:
   - `sudo -n -l -U`;
   - `date +%3N`;
   - `install` and `cp -p --remove-destination` over a link;
   - `permitrootlogin`'s spelling.
2. A group without its user, which the plan refuses.
3. A server set up by hand, adopted with `deployUserSudo` and only what is missing applied:
   - a `deploy` user in `sudo`;
   - nginx and the archive's PHP;
   - a custom `AuthorizedKeysFile`, which stays in effect.

### Deploy Phase 4

Each file runs both VMs through its scenarios in order. They build on the provisioned VMs `provision.vm.test.ts` leaves. Run on their own on fresh VMs, they provision first: 24.04 with MySQL, 26.04 with MariaDB and the archive's PHP. Each puts back what it changed on the VM.

`backups.vm.test.ts` (DEPLOY-41), a backup timer through the change-set engine:

1. Install: the script, the units and the folder are root's (0755, 0644, 0700), the timer is enabled and active, and no file holds a credential.
2. Run now three times with keep 2. `systemctl start --no-block` ends the job before the dump. Two dumps stay, each root's 0600 and a whole gzip with the table in it.
3. A plain remove: the timer and its files go, the dumps stay.
4. The purge after it: the folder alone, at the destructive rung (review of #403).
5. root's login moved to a password kept in `/root/.my.cnf`: the plan refuses `backupNeedsSocketAuth`, since the timer's unit (`ProtectHome=yes`) can't read root's home.

`heartbeats.vm.test.ts` (DEPLOY-42). A test endpoint on each VM, https on `localhost:8443` with a certificate the VM trusts for the run, records the paths the Server pings:

1. A URL on localhost is refused unless it's on the user's network. The listing shows only its host.
2. Every 5 minutes: the file with the URL is root's 0600, the timer pings within minutes, and no change set, job or journal line holds the URL.
3. Send a test ping waits for curl, and the endpoint has it.
4. A `setUrl` after the plan: its apply is `PREVIEW_REQUIRED` `mismatch`, and the Server keeps its URL.
5. After a backup instead: its success pings the URL, and its failure (the database dropped) pings `<url>/fail`.
6. Remove: the units, the files with the URL, and the backup's `OnSuccess=`/`OnFailure=` lines go.

`audit.vm.test.ts` (DEPLOY-40). Each audit leaves sshd's settings, the firewall, sudo's rules and apt's cache as they were:

1. As the deploy user, without passwordless sudo: `partial`, the root reads named, ports without process names.
2. As root on the provisioned VM: whole, with no password login or firewall finding.
3. A drop-in that `sshd -T` can't parse: `partial` with `sshd` named, never "Nothing found" (review of #402). The running sshd never reads it again, so logins keep working while it's there.
4. Debian's default `inet filter`, with no rule in it: no `foreignFirewall`. One rule added: found.

`logs.vm.test.ts` (DEPLOY-39), against a hand-made release under `/var/www/vmshop`, owned by the deploy user:

1. As `ubuntu` (cloud-init's passwordless sudo): PHP-FPM's log in 24.04's `root:syslog 0775` `/var/log` reads, and nginx's in `/var/log/nginx`.
2. `/var/log/nginx` writable by `adm`: `unsafeLogPath`. With `fs.protected_hardlinks=0`, every root source is `unsafeLogPath` (review of #405).
3. As root: the app's log is `unsafeLogPath`.
4. As the deploy user: root's sources are `sudoRequired`, and the app's log reads.
5. Through mawk, a line with a NUL before the `.env`'s secret (`a\0<secret>`) shows no part of it, on a read and on a follow. Unfollow leaves no `tail` on the VM.

`ci.vm.test.ts` (DEPLOY-43), push-to-deploy's forced command. It needs no provisioning: it adds its own user, `cideploy`, a bare repository with a `main` and an `other` branch, and a CI key under the state folder.

1. Anything but one full SHA exits 2 and changes nothing: `;`, `$(…)`, backticks, a newline, a short or upper-case SHA, a command, a branch name. Another branch's commit is fetched, refused (exit 1), and nothing switches.
2. A SHA on `main` deploys, with `"by":"ci"` in the history.
3. The CI's ssh goes in the middle of a deploy: the deploy still ends and frees the lock.
4. A shell, with `ssh -T` or `ssh -tt`, exits 2 like any other command.
5. The key line has no pty, no forwarding and no user rc.
6. After the core's revoke, the key gets no further than sshd, and the user's other keys stay.

Still open (`it.todo`): the CI status should say when the Server's `AuthorizedKeysFile` leaves out `~/.ssh/authorized_keys`. The core doesn't read it yet.

**Not run in this harness**, so the manual checks in `e2e/manual-checks.yaml` cover them:

- an IPv6 client (Multipass gives the VMs IPv4 only);
- a real VPS;
- the Windows run.

Since the review of #343, the tests also check:

- Composer's binary is `root:root 755`;
- NodeSource's `nodejs` wins over the archive's, since there is no apt pin;
- every service the profile names is enabled and active, on both releases (26.04 provisions MariaDB and Redis);
- on 24.04, the ondrej PPA has a build of each PHP version PR 6's table names, 8.6 included.
- since #343 merged: `/usr/bin/node` on both releases. The installed one (NodeSource's) resolves to a root-owned file under `/usr`. The archive's package, downloaded and listed only, ships it as a file or a link that stays within `/usr`. The facts read follows such a link (`readlink -f`).

Two things from that review stay open, for the maintainer:

- **A NodeSource source made by hand** (`/etc/apt/sources.list.d/nodesource.sources`) with another `Signed-By`: apt refuses two sources for one repository with different keys, so the Node module fails. Walk it as a manual check (DEPLOY-35) and decide whether provisioning should refuse first.
- **Phase 2's PHP install** fetches the ondrej PPA's key from Launchpad over https (`add-apt-repository`) instead of pinning it, as NodeSource's is. Decide whether to pin it.

Until the tests have passed on 26.04, the docs call it a preview.

### Monitor Phase 3

`monitor.vm.test.ts` (MON-32–MON-34), a server's upkeep through the change-set engine, as the monitor applet reaches it through the core's server-changes seam, then through the monitor's own methods. It needs no provisioning: it adds a flat apt repository, `/srv/suite-vm`, with a `suite-vm-dummy` package (its one config file `/etc/suite-vm-dummy.conf`) in a `-security` suite, and a `suite-vm-sleeper` service, and removes them after. The kernel scenario installs a kernel from the Ubuntu archive, and the last scenario reboots the VM into it.

1. Updates by name: the plan pins `suite-vm-dummy=1.1`, the job installs exactly that, and a hand-edited config file stays.
2. A newer version published and fetched after the plan: the job stops in `verify` with `changedSincePlan`, and nothing installs.
3. A version that conflicts with an installed package: the plan refuses `updatesWouldRemove`.
4. A restart of `cron.service` restarts it. `ssh.service` is refused (`unitNotRestartable`).
5. Through the monitor's methods: `suite-vm-dummy=1.5` is planned (pinned, local config files kept) and installed, and an updates check then finds nothing pending.
6. Through the monitor's methods: `suite-vm-sleeper`'s binary is replaced while it runs, so needrestart lists it. Its restart gives it a new PID and takes it off the list; `ssh.service` is refused (`unitNotRestartable`).
7. Through the monitor's methods: the installed kernel metapackage (`linux-generic`, `linux-virtual` or `linux-kvm`) is upgraded, with the `rebootAfter` warning, and the Kernel card then shows a newer kernel installed than running. Skipped when the archive has no newer kernel than the VM runs.
8. Through the monitor's methods, a reboot is scheduled a minute out. While it is, the monitor plans nothing else and deploy's jobs refuse `serverLocked`. Cancel removes it, and a second cancel refuses `noRebootScheduled`. Applied again, `monitor.reboot.changed` follows the VM down and back to `done`, running the kernel step 7 installed (or the one the plan named), with its watched services running and no `rebootFailed` alert.

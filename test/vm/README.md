# Provisioning VMs

Two throwaway Multipass VMs, Ubuntu 24.04 and 26.04, for the provisioning tests that need systemd, sshd and ufw (deploy Phase 3 plan §6, PR 9). They run only on a machine with Multipass, never in `pnpm test` or the daily dev run.

```bash
pnpm test:vm:up      # launch both VMs with a fresh test key and password (refuses if either exists)
pnpm test:vm         # the VM tests, against the running VMs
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

`pnpm test:vm` checks that both VMs are running, sets `SUITE_VM_STATE` to the state folder, and runs the Vitest files under `packages/core/test/vm/` on their own (`provision.vm.test.ts`). `pnpm test` leaves `test/vm/` out unless `SUITE_VM_STATE` is set (vitest.config.ts), and the tests skip themselves without it.

`down` deletes and purges the two VMs by name (`multipass delete --purge <name>`), and no other VM. It never runs `multipass purge`, which would purge every deleted VM on the machine.

## The tests

`packages/core/test/vm/provision.vm.test.ts` runs each VM through its scenarios in order, each building on what the one before left. A whole run takes about an hour.

**24.04:**

1. A guard that can't be proved reverts and changes nothing:
   - UsePAM off, so the locked deploy user can't log in by key;
   - keys this machine doesn't hold.
2. The core dies during the ssh guard: password login works again within 130 s.
3. A whole provision, then over SSH:
   - password login is refused;
   - root and the deploy user log in by key;
   - `sshd -T` shows the hardened values;
   - ufw is active with SSH, 80 and 443;
   - swap is on, and the time zone and NTP are set;
   - PHP-FPM, `composer --version` and `node --version` work;
   - MySQL answers by socket;
   - `apt-config dump` shows the periodic settings and the origins.
4. A second plan with nothing to apply.
5. A drop-in that sorts first and turns password login back on: the plan refuses it.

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

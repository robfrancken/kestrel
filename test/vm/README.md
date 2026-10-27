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

`pnpm test:vm` checks that both VMs are running, sets `SUITE_VM_STATE` to the state folder, and runs the Vitest files under `packages/core/test/vm/` on their own. Those tests arrive with PR 9b. Until then it finds none and passes.

`down` deletes and purges the two VMs by name (`multipass delete --purge <name>`), and no other VM. It never runs `multipass purge`, which would purge every deleted VM on the machine.

## For PR 9b

**The VM tests** (plan §6, PR 9):

1. a fresh provision on each release, then over SSH:
   - password login is refused;
   - root and the deploy user log in by key;
   - `sshd -T` shows the hardened values;
   - ufw is active with SSH, 80 and 443;
   - swap is on, and the timezone and NTP are set;
   - PHP-FPM, `composer --version` and `node --version` work;
   - MySQL answers by socket;
   - `apt-config dump` shows the periodic settings and the origins;
2. a second run plans nothing;
3. keys this machine doesn't hold: the `user` guard reverts, sshd is unchanged, and root still logs in;
4. the core killed during the `ssh` guard: password login works again within 130 s;
5. a hand-built VM (a `deploy` user in `sudo`, nginx installed by hand) is adopted with `deployUserSudo`, and only the missing modules apply.

**Check on 26.04 first** (the #318 and #320 review notes). Ubuntu 25.10 and later ship sudo-rs and uutils coreutils, so check each of these against the core's commands:

- `sudo -n -l -U <user>`, which the `appUserSudo` warning reads;
- `install` over a symbolic link;
- `cp -p --remove-destination`;
- `date +%3N`;
- `permitrootlogin`'s spelling in `sshd -T` on both 24.04 and 26.04 (`prohibit-password` or `without-password`; the guard accepts both).

Until these pass, the probe marks 26.04 as preview.

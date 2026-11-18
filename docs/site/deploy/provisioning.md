# Provisioning

The [Server page](./servers.md)'s **Provision** tab turns a fresh Ubuntu server into one ready to deploy to:

- a deploy user with your keys, and SSH hardened, without ever locking you out;
- the base tools, swap, time sync and the firewall;
- nginx, PHP, Composer, Node, a database and Redis;
- Supervisor, certbot, unattended upgrades and fail2ban.

Run it again at any time: each part checks the server first and changes only what is missing. That's also how it adds a PHP version, repairs a server, or takes over one set up by hand.

## Before provisioning

{brand} first reads the server, changing nothing. **Before provisioning** lists what it needs, each with how to fix it when it isn't met:

| Check       | Needs                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| **System**  | Ubuntu 24.04 or 26.04 LTS                                                                               |
| **systemd** | systemd running. A container usually has no systemd, so it can't be provisioned                         |
| **apt**     | `apt-get` and `dpkg-query`                                                                              |
| **Access**  | root, or a user with passwordless sudo. {brand} never asks for a sudo password                          |
| **Login**   | a key login. Provisioning turns password login off, so a Server that logs in with a password is refused |

**Fix what isn't met, then check again.** Until every check is met, there's no plan.

Ubuntu 26.04 is a preview until the provisioning VM tests have passed on it: see [Ubuntu 26.04](#ubuntu-26-04) below.

## The profile

The form is the profile: what the server should have.

| Field                         | What it sets                                                                    | Suggested                                                    |
| ----------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| PHP                           | One to four versions side by side, and the CLI default                          | the versions the server and its linked recipes use, else 8.4 |
| Database                      | MySQL, MariaDB, PostgreSQL or none: localhost only, root by socket, no password | none                                                         |
| Redis                         | on or off                                                                       | off                                                          |
| Node                          | NodeSource with an LTS major, Ubuntu's own, or none                             | NodeSource 24                                                |
| Deploy user                   | the user deploys run as, without sudo                                           | `deploy`                                                     |
| Keys                          | the public keys that may log in as the deploy user                              | the keys your login already uses, without options            |
| Root login                    | by key only, or off                                                             | by key when you provision as root, else off                  |
| Swap                          | a swap file's size, added only when the server has no swap                      | 2048 MiB                                                     |
| Time zone                     | the server's zone; NTP is turned on                                             | UTC                                                          |
| Unattended upgrades, fail2ban | on or off                                                                       | on, off                                                      |

The profile holds no secret: names, sizes and public keys only. The last step records it in `/etc/<exe>/provision.conf` on the server, so the next time anyone opens the tab, from any computer, the form starts from it.

## The plan

**Plan** reads the server once more and lists every part with what it found, such as **nginx installed** or **No swap**:

- **done:** already in place;
- **off:** the profile leaves it out;
- **apply:** the exact changes it would make, as on the Server page: each file with its diff, each command, each package.

**Run on _server_** changes the server now, one part at a time (the plan says how many change sets it runs). It asks once, on [the safety ladder](../guide/safety.md)'s **Provision** rung, raised to the highest rung of any change in the plan. That one approval covers the whole plan.

The run then applies one part at a time. Just before each one, {brand} plans it again. If anything changed on the server since you approved, the run stops before that part, with nothing of it or after it applied. A part that is now in place is skipped.

The parts that change sshd or the firewall end in **Checking access**, as the [firewall's timed revert](./firewall.md#the-timed-revert) does: see [SSH hardening](#ssh-hardening).

## The run

A run goes on, on the server, part by part, whatever happens to your computer. If {brand} quits or loses the server, the run shows as detached.

Opening it again (from its notification, say) only follows the part that was running. Nothing more starts until you click **Continue**, which plans each remaining part again first and never asks for a new approval.

**Stop provisioning** asks first, naming the running part and the parts already finished. It stops the running part, putting back its files, and ends the run. The parts before it stay applied: each left the server working.

Each run is in the tab's **Provisioning** history. A run started from a Project's environment is on that Project's timeline too.

## SSH hardening

The **Deploy user** and **SSH hardening** parts:

- **The deploy user:** made without a password. Its keys go in `/etc/ssh/<exe>-keys/<user>`, a file only root can change, which sshd reads through a drop-in.
- **Login:** password and keyboard-interactive login go off for every user. Root logs in by key only, or not at all.
- **Drop-ins:** `00-<exe>-keys.conf` and `00-<exe>-hardening.conf` sort before cloud-init's `50-cloud-init.conf`, so their values win. `sshd_config` and cloud-init's file stay as they are.
- **Your own key files:** if sshd already reads keys from a file of your own (`AuthorizedKeysFile`), the drop-in keeps that file and adds root's after it.

Neither part can lock you out:

1. Before anything reloads, the server checks with `sshd -T` that sshd would use the new settings for each login that stays: your login, and the deploy user. It refuses if a file read earlier, or a `Match` block, overrides them.
2. The server sets itself to put sshd's files back in two minutes.
3. sshd reloads. Your open session stays.
4. {brand} opens **new** sessions, as your login and as the deploy user. Only once every one of them gets in does it tell the server to keep the change.

If they don't all get in, sshd's files go back by themselves, and the part ends **Reverted**. This covers:

- this computer holds none of the profile's keys;
- `AllowUsers` or `DenyUsers` keeps the deploy user out;
- the laptop sleeps;
- {brand} quits.

It also refuses before planning when provisioning would lock out a login it can't prove:

- another saved Server for the same machine that logs in with a password, or can fall back to a stored one;
- one that logs in as root, when root login turns off;
- a deploy user that is the login you provision with.

Two saved Servers count as the same machine when their host, port and jump hosts match, the host compared as written. A Server saved by IP address and another by name for the same machine aren't recognised as one: give both the same host.

## What provisioning never does

- **Passwords:** it never stores or sends one. The deploy user has none, and the database uses socket auth.
- **Private keys:** it never reads one, on the server or here. Only the public halves of keys are read and written.
- **Removing:** it never removes, uninstalls, upgrades all packages or reboots. A smaller profile changes nothing: remove a PHP version or a service from the Server page.
- **Files outside the profile:** it never edits a file it doesn't manage (`sshd_config`, `50-cloud-init.conf`, `20auto-upgrades`, `/etc/fstab`), nor a site, pool, worker or cron file. As root, it never writes under a home.

## What the server reaches

The plan lists the hosts the server itself will reach:

- Ubuntu's archive and security mirrors;
- the ondrej PHP PPA (`ppa.launchpadcontent.net`, `api.launchpad.net`);
- `getcomposer.org` and `composer.github.io`, for Composer's installer and its signature;
- `deb.nodesource.com` when Node comes from NodeSource;
- Ubuntu's NTP pool.

{brand} itself only connects to the server over SSH.

**Composer:** the installer runs only after its SHA-384 matches the signature Composer publishes.

**NodeSource:** its signing key comes with {brand} and is written into the apt source, so apt trusts exactly that key.

## Ubuntu 26.04

Provisioning supports 26.04 as a preview, until the provisioning VM tests (`pnpm test:vm`) have passed on it:

- **PHP:** the ondrej PPA builds PHP for 24.04, but not for 26.04. On 26.04, a PHP version the server doesn't have yet is refused (**One of the PHP versions has no build for this server's release.**). Install it from the release's archive or from packages.sury.org, and provisioning finds it in place.
- **NodeSource:** apt on 26.04 may refuse NodeSource's key for its older signatures. Choose Ubuntu's own Node there if the Node part fails.

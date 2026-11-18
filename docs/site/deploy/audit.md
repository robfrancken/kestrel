# The security audit

The [Server page](./servers.md)'s **Audit** tab looks over the server's security: sshd, the firewall, updates, sudo and the ports listening. It only reads: it changes nothing, and each fix opens [Provisioning](./provisioning.md) for you to review.

## Run audit

Click **Run audit** (**Run again** once there's one). The tab opens on the server's last audit, with **Audited** and when it ran. Counting the security updates can take a minute.

The audit reads:

| Part                 | What it reads                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **sshd**             | Its settings in effect, with `sshd -T`: password login, root login and its ports.                                         |
| **The firewall**     | Whether ufw is installed and on, its rules, and how many iptables or nftables rules neither ufw nor fail2ban made.        |
| **Updates**          | Whether unattended upgrades is installed and switched on, and how many security updates wait, from a simulated `apt-get`. |
| **sudo**             | The members of the sudo, admin and wheel groups, and whether sudo asks each one for a password.                           |
| **Listening ports**  | Every TCP and UDP port the server listens on, on which address, and the process behind it.                                |
| **Reboot, fail2ban** | Whether a reboot is waiting, and whether fail2ban is running.                                                             |

<DocsScreenshot name="deploy-audit" alt="The Audit tab of shop-staging after Run audit: findings such as Password login is on · High · Fix in SSH hardening, each with its severity, then Listening ports with sshd, nginx, MySQL and Redis, the sudo members, and the security updates waiting" caption="The Server page: Audit" light-only />

## Findings

**Findings** lists what the audit found, the most serious first, or **Nothing found.**:

| Finding                         | Severity                                | Fix                                              |
| ------------------------------- | --------------------------------------- | ------------------------------------------------ |
| **Password login is on**        | High                                    | **Fix in SSH hardening**                         |
| **Root can log in**             | High; Low when root logs in by key only | **Fix in SSH hardening**                         |
| **The firewall is off**         | High, also when ufw isn't installed     | **Fix in Firewall**                              |
| **… is open to everyone**       | High; Medium when a ufw rule allows it  | **Fix in Firewall**                              |
| **Unattended upgrades are off** | Medium                                  | **Fix in Unattended upgrades**                   |
| **Security updates waiting: …** | Medium                                  | **Fix in Unattended upgrades**, when they're off |
| **sudo asks … for no password** | Medium                                  | None: remove its `NOPASSWD` line with `visudo`   |
| **Rules outside ufw: …**        | Medium                                  | None: check them on the server                   |
| **A reboot is waiting**         | Low                                     | None: reboot when it suits you                   |
| **fail2ban isn't running**      | Low                                     | **Fix in fail2ban**                              |

Each finding says what it means and how to fix it.

- **Open to everyone** is a port that listens on every address and that the firewall lets through, besides SSH's port, 80 and 443, such as `0.0.0.0:6379/tcp`.
- **sudo asks … for no password** leaves out root, and the Server's own user, whose passwordless sudo every change on the Server page needs.
- **Rules outside ufw** counts rules other tools made, such as Docker's, which can open ports past ufw.

Below the findings, **Listening ports** lists each port with its address (**Every address** or **One address only**) and its process, and **sudo, admin and wheel members** says whether sudo asks each one for a password.

## Fix

**Fix in** opens the **Provision** tab with the fields that fix the finding set: root login off (or by key only, when root is the login you use), unattended upgrades on, or fail2ban on. A note names the finding and the part that fixes it: **…review the profile, then Plan. Nothing changes on the server until you apply the plan's change sets.**

Fix plans nothing and applies nothing. You review the profile, click **Plan**, then **Apply _n_ change sets to _server_**, with its own approval and its [lockout guards](./provisioning.md#ssh-hardening).

## Without sudo

Reading sshd, ufw's rules, whether sudo asks for a password, and the processes behind the ports needs root or passwordless sudo. Each of those reads is one `sudo -n -- <command>`, with a time limit: never a root shell, and {brand} never asks for a sudo password.

Without them, the audit is partial, and says what it couldn't read, such as **This audit couldn't read sshd's settings: they need root or passwordless sudo.** With nothing found, it says **Nothing found in what could be read.** The same goes when `sshd -T` fails even as root: the audit never says **Nothing found.** about what it couldn't read.

## What the audit never does

- **Change anything:** no file, package, service or rule. The update count comes from `apt-get`'s simulation, which installs nothing.
- **Keep the server's output:** this computer keeps each Server's last audit, as findings, ports, user names and counts.
- **Show server text as anything but text:** each field is cut short, and stripped of control characters, on the server.

## Known limits

- **Rules outside ufw** counts the rules, without saying what they allow.
- **Without sudo**, a port's process is unknown, and an open port is reported only when ufw isn't installed, since ufw's rules can't be read.
- **sudo asks … for no password** leaves out only this Server's own user. A user that another saved Server logs in as shows too: keep its sudo if {applet.deploy} needs it there.

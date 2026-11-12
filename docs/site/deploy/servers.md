# The Server page

Each saved [Server](../guide/servers.md) has a page in {applet.deploy}: what's on the server, and its web server, PHP, services, workers, cron and firewall. Every change is a **change set**, shown exactly before anything runs, and applied by a job on the server that checks its work and puts the files back if a check fails.

## Open a Server

The sidebar's **Servers** group lists your saved Servers: click one to open its page. A change's notification opens it too, at that change.

The header shows the Server's name, its environment, `user@host:port`, when it was **Read**, and **Refresh**, which reads the server again. Below are twelve tabs: **Overview**, **Provision** (see [Provisioning](./provisioning.md)), **Sites**, **PHP**, **Services**, **Workers**, **Cron**, **Firewall**, **Backups** (see [Backups](./backups.md)), **Heartbeats** (see [Heartbeats](./heartbeats.md)), **Audit** (see [The security audit](./audit.md)) and **Activity**.

Opening the page changes nothing: it only reads the server. **Apply** in a change set is the only button that changes a server.

<DocsScreenshot name="deploy-server" alt="The Server page of shop-staging: the header with its address and Refresh, and the Overview with Ubuntu 24.04.1 LTS, uptime, load, memory, disk, Passwordless sudo, PHP 8.3 (CLI default, FPM running), MySQL and Redis running, and the nginx, Supervisor, certbot and ufw versions" caption="The Server page: Overview" light-only />

## Overview

The **Overview** reads the server with plain commands, as the Server's user, with no sudo:

| Row          | What it shows                                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------- |
| **System**   | The operating system, such as Ubuntu 24.04.1 LTS.                                                                      |
| **Uptime**   | How long it has been running.                                                                                          |
| **Load**     | The load averages over 1, 5 and 15 minutes.                                                                            |
| **Memory**   | How much is free, such as **1.1 GB free of 3.8 GB**.                                                                   |
| **Disk**     | How much of the root disk is free.                                                                                     |
| **Access**   | **Root**, **Passwordless sudo**, **sudo asks for a password** or **No sudo**.                                          |
| **PHP**      | Each installed version, such as **PHP 8.3**, with **CLI default**, and **FPM running**, **FPM stopped** or **No FPM**. |
| **Services** | MySQL, MariaDB, PostgreSQL and Redis, when installed, with their version and whether they're running.                  |
| **Tools**    | nginx, Supervisor, certbot and ufw, with their versions, or **…: not installed**.                                      |

Changes need Ubuntu 24.04 or 26.04, or Debian 12. On another system the Overview says **This system isn't supported: changes need Ubuntu 24.04 or 26.04, or Debian 12.**

## What needs root

Reading the server needs no sudo. Changing it does: every section says **Changes to … need root or passwordless sudo.** when the Server's user has neither, with the line to add: **Add "deploy ALL=(ALL) NOPASSWD: ALL" to its sudoers file. {brand} never asks for a sudo password.**

Each command that needs root runs on its own, as `sudo -n -- <command>`, exactly as the change set shows it: never a script under sudo.

What your app runs on the server (its PHP-FPM pool, its workers and its cron jobs) runs as the owner of the environment's deploy path, never as root: **The deploy path belongs to root. The app never runs as root.** When that owner is the Server's user and has passwordless sudo, the change set warns **The app's user has passwordless sudo: a bug in the app can run commands as root.** A separate user that owns the deploy path, with no sudo, keeps the two apart.

## Review changes

Each section's **Review changes** reads the server again, works out what has to change, and shows it in **Review changes to** the Server. Nothing has run yet.

<DocsScreenshot name="deploy-changes" alt="Review changes to shop-staging for shop · staging's site: the warning that a file was edited on the server, the nginx file with its diff open, the rest of the change set, and Changes here: confirm (default), with Discard and Apply" caption="Review changes" light-only />

- **Warnings**, such as **A file was edited on the server. Applying replaces the edit, as its diff shows.**
- **Changes**, in the order they run:
  - each file, as **New file**, **Changed** or **Removed**, with its diff: **Changes to** `/etc/nginx/sites-available/…`. A file already as it should be is left out.
  - each command, with what it's for (**Validate**, **Reload**, **Link**, **Install**, **Issue certificate**…), as it runs: `sudo -n -- nginx -t`.
  - packages to install or remove, and the sources it adds, such as **Adds the source ppa:ondrej/php**.
- **The server will reach** the hosts it will contact itself, such as Ubuntu's mirrors or Let's Encrypt. {brand} reaches none of them from your computer.
- **Changes here:** how careful the approval is, and where that comes from.

**Discard** throws the change set away. It holds for 15 minutes: after that, or once the server has changed, it says so, with **Review again**.

## Apply

**Apply** asks first, as [the safety ladder](../guide/safety.md) says for the kind of change, in the environment's colour:

| Change                                                         | Kind of action  |
| -------------------------------------------------------------- | --------------- |
| A site, a certificate, workers, cron, the PHP CLI default      | **Write**       |
| Removing a site, a PHP version, workers or a service           | **Destructive** |
| Installing PHP or a service; the firewall                      | **Provision**   |
| Starting, stopping or restarting a service; restarting workers | **Run code**    |

A change for a Project environment, such as its site, follows that environment's rungs, team floors included. A change to the server itself, such as a PHP version or the firewall, follows the Server's own environment.

Then a job runs on the server. Its steps:

1. **Lock**: one change at a time on a server, from any computer. Another says **Another change holds the server's lock.**
2. **Verify**: each file is still as the change set showed it. If someone changed one since, the job stops: **A file changed on the server since you reviewed the changes. Nothing was written.**
3. **Packages**, when the change installs or removes some.
4. **Files**: each file is backed up, then written, owned by root.
5. **Validate**: the services' own checks, such as `nginx -t` and `php-fpm8.3 -t`.
6. **Commands**, such as certbot.
7. **Reload**: the services pick up their new files.
8. **Access check**, for the firewall only. See [The firewall](./firewall.md#the-timed-revert).
9. **Unlock**.

If a check, a command or a reload fails, the job puts every file back, checks again and reloads: **Reverted**, with **The files were restored and the services reloaded.** It never uninstalls a package it installed: the change set warns **If the job fails, its revert restores files but never uninstalls packages.**

<DocsScreenshot name="deploy-job" alt="A site job on shop-staging that Succeeded: Steps with each step's time, and its Output" caption="The Server page: Activity, at a job" light-only />

A job ends as **Succeeded**, **Failed** (with **Failed at** the step and its exit code), **Reverted** or **Cancelled**. **Output** shows what each step printed. **Cancel** stops it: **Cancelled before anything changed.**, or, once it has written files, **Cancelled. The files were restored.**

The job runs on the server, not in {brand}: closing {brand}, or losing the connection, doesn't stop it. If the connection drops, the job says **Lost contact with** the server, with **Reconnect**: it picks up the job where it is, and nothing runs again.

## Activity

**Activity** lists the changes made to the Server from this computer, newest first, each with its state: click one to see its steps and output, and **Back to Activity** to return. A change for a Project environment also goes on the Project's [timeline](../guide/projects.md#the-project-timeline).

## Managed files and drift

Every file {applet.deploy} writes on a server starts with a header line, which records the hash of what's below it:

```
# <command>-managed v1 sha256:3f2a… · {brand} {applet.deploy} · shop · production · do not edit: edits show as drift
```

Its name starts with `<command>-`, after {brand}'s command name, and it lives in one of these folders:

- **Sites, workers, cron and TLS:** `/etc/nginx/sites-available/`, `/etc/php/<version>/fpm/pool.d/`, `/etc/supervisor/conf.d/`, `/etc/cron.d/` and `/etc/letsencrypt/renewal-hooks/deploy/`.
- **[Provisioning](./provisioning.md):** `/etc/ssh/sshd_config.d/` (`00-<command>-keys.conf` and `00-<command>-hardening.conf`), the deploy user's keys in `/etc/ssh/<command>-keys/<user>`, `/etc/systemd/system/` (the swap unit), `/etc/apt/apt.conf.d/`, `/etc/apt/sources.list.d/`, and its profile, `/etc/<command>/provision.conf`.
- **[Backups](./backups.md):** a timer and a service in `/etc/systemd/system/`, and the script they run, `/usr/local/lib/<command>/backup-<name>.sh`.
- **[Heartbeats](./heartbeats.md):** a timer and a service in `/etc/systemd/system/`.

{brand} never touches a file in those folders whose name doesn't start that way, except the few named above. Besides its managed files, it writes only:

- the releases and the deploy logs, in the environment's deploy path (see [Releases](./releases.md));
- a backup's dumps, in `/var/backups/<command>/<name>/`;
- a heartbeat's URL, in `/etc/<command>/heartbeat-<name>.conf`, which only root can read and no change set shows;
- the swap file, `/var/lib/<command>/swapfile`, when provisioning adds swap;
- the line of a [push-to-deploy](./push-to-deploy.md) key, in the deploy user's `~/.ssh/authorized_keys`.

Packages it installs put their own files where the system's package manager does.

The **Managed files** of each section say how each file compares, with what to do:

| It says                           | Because                                                                  | Do this                                                                                                               |
| --------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| **Up to date**                    | The file is as the project file renders it.                              | Nothing.                                                                                                              |
| **Edited on the server**          | Someone changed the file by hand: its text no longer matches its header. | **Apply** replaces the edit, showing it first; **Keep live** records the server's text as it is.                      |
| **Differs from the project file** | The project file now says something else.                                | **Review changes**.                                                                                                   |
| **Missing on the server**         | The project file expects it, but it isn't on the server.                 | **Review changes** creates it.                                                                                        |
| **Not written by {brand}**        | A file at one of these paths has no header: someone else wrote it.       | **Review changes** replaces it, warning **A file at a managed path wasn't written by {brand}. Applying replaces it.** |

{brand} never writes over a file without showing you its diff first, and the job's **Verify** step refuses if it changed since.

**Keep live** keeps a hand edit: it rewrites the file's header only, so the server's text becomes the one on record. The text itself doesn't change. If the project file renders something else, the file then shows **Differs from the project file**.

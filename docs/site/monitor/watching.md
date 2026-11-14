# Watch a server

{applet.monitor} watches Servers you saved in {brand} (see [Servers](../guide/servers.md)), the same ones {applet.deploy} deploys to. Nothing is installed on the server: every check is a read over SSH, as the Server's login.

## Watch

Click **Watch a server** and pick a saved Server. {applet.monitor} checks it straight away: what the login can read, then health, services, logs and updates. Its page fills within a few seconds.

Two Servers can be one machine, for example one record logs in as `deploy` and another as `root`. {applet.monitor} watches a machine once: the list says "watched as deploy@web-1" for the other record. To read through the other login instead, use **Switch login…** in the server page's ··· menu.

## How often it checks

| Check                              | While the server's page is open | Otherwise       |
| ---------------------------------- | ------------------------------- | --------------- |
| Health, services and new log lines | every 60 seconds                | every 5 minutes |
| Logs, while **Live** is on         | every 5 seconds                 | —               |
| Updates and the kernel             | every 30 minutes                | every 6 hours   |
| Which logs and services there are  | every 30 minutes                | every 6 hours   |
| What the login can read            | daily                           | daily           |

Checks run while {brand} is open. When it was closed, or the server couldn't be reached, the charts show a gap and say why. Settings → Tools → {applet.monitor} changes both intervals.

{applet.monitor} keeps one SSH session open to each server, so a check doesn't log in again every time. A server that keeps failing is tried less and less often, up to once an hour.

## The access it needs

The login alone is enough for health, services, pending updates, the kernel and the logs anyone can read. Many logs are readable only by two groups:

| Group             | What it opens                                                                              | Command                                   |
| ----------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------- |
| `adm`             | nginx's logs, `auth.log`, MySQL's, PostgreSQL's and Redis's logs, unattended-upgrades' log | `sudo usermod -aG adm deploy`             |
| `systemd-journal` | the journal of every unit, and the kernel's messages                                       | `sudo usermod -aG systemd-journal deploy` |

Run the command on the server, with your login's name in place of `deploy`, then choose **Check now**: {applet.monitor} connects again and reads the new access. The server's page names every gap with its command and **Copy**.

If the login already has passwordless sudo, {applet.monitor} also uses it for a few reads that need root, such as Supervisor's programs, Docker's containers and root-only log files. Each is one `sudo -n` command from a fixed list, never a shell. {brand} never asks for a sudo password and never stores one.

::: warning Use a separate login for {applet.monitor}
If the login is the one that runs your app (it owns the app's folder), {applet.monitor} says so. Giving that user `adm` lets a bug in the app read every log on the server. Save a second Server record for the machine with a login of its own, and **Switch login…** to it. {applet.monitor} never adds anyone to the `docker` group: that is root by another name.
:::

## When it can't connect

Checks nobody started never ask you anything. A check that would ask for a password, a passphrase or a code marks the server **Sign in needed**, and {applet.monitor} checks it only while its page is open, where you can answer. A changed host key marks it **Host key changed** and stops every check until you review the key in Settings → Servers.

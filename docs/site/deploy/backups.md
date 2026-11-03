# Backups

The [Server page](./servers.md)'s **Backups** tab sets up timers on the server that dump a database to a folder there, on a schedule, keeping the newest dumps. The server's own systemd runs them, whether {brand} is open or not. Every change is a [change set](./servers.md#review-changes), shown before anything runs.

## Add a backup

1. Click **Add a backup**.
2. Fill in **New backup**:

   | Field             | What it sets                                                                                                                         |
   | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
   | **Engine**        | **MySQL**, **MariaDB** or **PostgreSQL**, running on this server.                                                                    |
   | **Name**          | Names the timer and its folder, `/var/backups/<command>/<name>`: lowercase letters, digits and `-`, up to 32, not ending in `-fail`. |
   | **Database**      | The database to dump, as the engine names it: letters, digits and `_`, up to 64.                                                     |
   | **Dumps to keep** | From 1 to 90. Older dumps are deleted after each run.                                                                                |
   | **Schedule**      | **Hourly**, **Daily**, or **Daily at…** a **Time of day**, such as `03:00`, in the server's time zone.                               |

3. Click **Review changes**, check the change set, and **Apply**.

The tab lists each backup, such as **MySQL · shop · Daily at 03:00 · Keeps 7 dumps**, with its **Next run**, its last run (**Succeeded** or **Failed**, or **Not run yet**), and its dumps, newest first, each with its name, size and time. A backup that a [heartbeat](./heartbeats.md) follows says so, such as **Pings heartbeat nightly-hb after each run**.

<DocsScreenshot name="deploy-backups" alt="The Backups tab of shop-staging with one backup, shop: MySQL · shop · Daily at 03:15 · Keeps 7 dumps, its next and last run, Pings heartbeat shop after each run, Edit, Run now, Remove and Remove with dumps, and three dumps with their sizes" caption="The Server page: Backups" light-only />

**Edit** opens the same form. Applying it rewrites the backup's files, and a timer that was running takes its new schedule.

## What it writes

Each file is root's, written as the change set shows it:

- `/usr/local/lib/<command>/backup-<name>.sh`: the script the timer runs.
- `/etc/systemd/system/<command>-backup-<name>.service`: runs the script as root, at low CPU and disk priority, with the home folders hidden, and able to write only to the backup's folder. With a [heartbeat after it](./heartbeats.md#after-a-backup), it also starts the heartbeat's ping when a run succeeds (`OnSuccess=`), and its failure ping when one fails (`OnFailure=`).
- `/etc/systemd/system/<command>-backup-<name>.timer`: the schedule. Each run starts within 10 minutes of its time, and a run missed while the server was off happens once it's back.
- `/var/backups/<command>/<name>/`: the dumps' folder, which only root can open.

Each run dumps the database with `mysqldump --single-transaction` (`mariadb-dump` for MariaDB) or `pg_dump`, compresses it with gzip under a temporary name, and renames it once it's whole, such as `shop-20261028-030412.sql.gz`, the time in UTC, readable by root only. It then deletes the oldest dumps beyond **Dumps to keep**.

Before it plans an install, {brand} checks, as root, that:

- the engine is installed and running: else **Install it from the Services tab, or choose the engine the Server runs.**, or **Start it from the Services tab, then try again.**;
- its dump tool is there;
- it logs in over the socket, without a password (see [No passwords](#no-passwords)), and has the database: else **That database doesn't exist on the server.**;
- `/usr/local/lib/<command>`, `/var/backups/<command>` and the backup's folder are folders of root's that only root can write, not links. Otherwise it refuses, and says which folder and why: {brand} puts no script root runs, nor a dump, in a folder someone else could change.

The change set for an install, and for **Run now**, warns when the backup folder's disk has less free space than twice the backup's last dump: **The backup folder’s disk has less free space than twice the last dump: the next dump may fill it.** It's a warning only: you can still apply.

## No passwords

A dump logs in through the engine's own socket: as root for MySQL (`auth_socket`) and MariaDB (`unix_socket`), and as `postgres` by peer authentication for PostgreSQL. The form has no password field, so no file on the server holds one: **Dumps log in through the engine's socket as root (or postgres), so nothing here asks for a password, and no file on the server holds one.**

An engine whose admin login needs a password is refused: **The database engine's admin login needs a password, and {brand} never puts one in a timer.** Let root log in through the socket, or `postgres` by peer authentication (`local all postgres peer` in `pg_hba.conf`), as Ubuntu's packages and [provisioning](./provisioning.md) set them up. A password in `/root/.my.cnf` doesn't count: the timer can't read root's home.

## Run now and remove

- **Run now** starts a dump straight away, without waiting for it to end, so the server stays free for other changes. **Last run** shows how it went once it has finished.
- **Remove** turns the timer off, then removes its three files. The dumps stay in their folder: **Removing it keeps its data on the server: a service's data, or a backup's dumps.** A heartbeat that pinged after it stays on the server, with nothing to start it: edit or remove it on the [Heartbeats](./heartbeats.md) tab.
- **Remove with dumps** also deletes the backup's folder, with every dump in it. Nothing brings them back.
- **Delete the dumps** shows below the list for each backup a plain **Remove** took off the server, since its dumps are still there. It deletes that backup's folder alone. {brand} finds these backups in the server's latest 50 jobs: dumps from an older remove aren't offered.

If a step of a change fails, the job puts the files back, as every change set does (see [Apply](./servers.md#apply)).

## Approval

**Apply** asks first, as [the safety ladder](../guide/safety.md) says:

| Change                              | Kind of action  |
| ----------------------------------- | --------------- |
| Adding or editing a backup, Remove  | **Write**       |
| Run now                             | **Run code**    |
| Remove with dumps, Delete the dumps | **Destructive** |

A backup is a change to the server itself, so it follows the rungs of the Server's own environment. When you've saved the same machine as more than one Server, such as one for your login and one for the deploy user, it follows the strictest of their environments.

## What the server needs

- Root or passwordless sudo: without it, the tab says what to add, and reads nothing.
- systemd, and a system the Server page can change (see [Overview](./servers.md#overview)).
- MySQL, MariaDB or PostgreSQL on the server itself, running, with socket or peer authentication for its admin login.

## Known limits

- **Socket or peer authentication only.** An engine whose admin login needs a password can't be backed up, nor can a database on another machine, such as a managed one.
- **Dumps stay on the server.** They don't survive losing it: copy them somewhere else yourself.
- **No restore.** {applet.deploy} lists the dumps but doesn't restore them: copy one off the server, and restore it with the engine's own tools.
- **Free space is checked only when you review a change.** The timer's own runs don't check it: keep an eye on **Disk** in the [Overview](./servers.md#overview), and set **Dumps to keep** to fit.
- **The same machine, by host.** Two saved Servers count as one machine when their host, port and jump hosts match, with the host compared as written. A Server saved by IP address and another by name for the same machine aren't recognised as one: a backup then follows only the environment of the Server you opened. Give both the same host.

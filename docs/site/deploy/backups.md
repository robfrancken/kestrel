# Backups

The [Server page](./servers.md)'s **Backups** tab sets up timers on the server that dump a database to a folder there, on a schedule, keeping the newest dumps. The server's own systemd runs them, whether {brand} is open or not. Every change is a [change set](./servers.md#review-changes), shown before anything runs.

## Add a backup

1. Click **Add a backup**.
2. Fill in **New backup**:

   | Field             | What it sets                                                                                                                                      |
   | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
   | **Engine**        | **MySQL**, **MariaDB** or **PostgreSQL**, running on this server, or **SQLite**.                                                                  |
   | **Database file** | SQLite only: the app's database file, such as `/var/www/shop/shared/database/database.sqlite`, under `/var/www`, `/srv`, `/opt` or a home folder. |
   | **Name**          | Names the timer and its folder, `/var/backups/<command>/<name>`: lowercase letters, digits and `-`, up to 32, not ending in `-fail`.              |
   | **Database**      | The database to dump, as the engine names it: letters, digits and `_`, up to 64. For SQLite, it names the dumps.                                  |
   | **Dumps to keep** | From 1 to 90. Older dumps are deleted after each run.                                                                                             |
   | **Schedule**      | **Hourly**, **Daily**, or **Daily at…** a **Time of day**, such as `03:00`, in the server's time zone.                                            |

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

A SQLite backup copies the file with sqlite3's own `.backup`, which is safe while the app writes to it, as the file's owner (so it leaves no file of root's beside it), then compresses the copy, such as `database-20261028-030412.sqlite3.gz`. Its timer may also write in the file's folder, which sqlite3 needs even to read a database in WAL mode.

The dumps a [restore](#restore-a-dump) takes first go in the backup's `before-restore` folder, listed under **Taken before a restore**. Nothing deletes them but **Remove with dumps** and **Delete the dumps**.

Before it plans an install, {brand} checks, as root, that:

- the engine is installed and running: else **Install it from the Services tab, or choose the engine the Server runs.**, or **Start it from the Services tab, then try again.**;
- its dump tool is there;
- it logs in over the socket, without a password (see [No passwords](#no-passwords)), and has the database: else **That database doesn't exist on the server.**;
- `/usr/local/lib/<command>`, `/var/backups/<command>` and the backup's folder are folders of root's that only root can write, not links. Otherwise it refuses, and says which folder and why: {brand} puts no script root runs, nor a dump, in a folder someone else could change.

The change set for an install, and for **Run now**, warns when the backup folder's disk has less free space than twice the backup's last dump: **The backup folder’s disk has less free space than twice the last dump: the next dump may fill it.** It's a warning only: you can still apply.

## No passwords

A dump logs in through the engine's own socket: as root for MySQL (`auth_socket`) and MariaDB (`unix_socket`), and as `postgres` by peer authentication for PostgreSQL. The form has no password field, so no file on the server holds one: **Dumps log in through the engine's socket as root (or postgres), so nothing here asks for a password, and no file on the server holds one.**

An engine whose admin login needs a password is refused: **The database engine's admin login needs a password, and {brand} never puts one in a timer.** Let root log in through the socket, or `postgres` by peer authentication (`local all postgres peer` in `pg_hba.conf`), as Ubuntu's packages and [provisioning](./provisioning.md) set them up. A password in `/root/.my.cnf` doesn't count: the timer can't read root's home.

## Restore a dump

Each dump has **Restore…**, and so does each one under **Taken before a restore**.

1. Click **Restore…** beside the dump.
2. Choose the **App**: the Project environment on this server whose app uses the database. It's chosen for you when the server serves only one. {brand} puts its Laravel app into maintenance mode while the restore runs, so nobody writes to the database half restored.
3. When the backup has a newer dump than the one you chose, tick **Restore this older dump anyway**: restoring it loses that newer dump's changes too.
4. Click **Review changes**, check the change set, and **Apply**. On a production server, you type its name to confirm.

The change set writes one script, `/usr/local/lib/<command>/restore-<name>.sh`, shown whole, and runs it as root. The script:

1. checks the dump is still there, and reads what it needs to recreate the database: its character set, or its owner and locale for PostgreSQL;
2. runs `php artisan down` in the app's live release, as the app's user, and makes sure `php artisan up` runs however the script ends;
3. dumps the database as it is now into `before-restore`, so you can undo the restore by restoring that dump;
4. drops the database, creates it again as it was, and loads the dump. For SQLite, sqlite3's `.restore` loads the dump into the file the app has open, as its owner.

When loading the dump fails, the script loads the dump it just took instead, and the job fails. The change set warns:

- **The database loses every change made since this dump.**
- **The app shows its maintenance page until the restore ends, whether it works or not.**
- **A newer dump of this backup is on the server**, when you chose an older one.

Before it plans, {brand} checks that the dump is on the server, that the app has `artisan`, and that the backups folder's disk has room for the dump it takes first, about as large as the backup's largest dump. Otherwise it says which, and plans nothing.

## Download a dump

**Download** beside a dump saves it on this computer. Pick where in the save dialog. {brand} reads the dump as root over SSH, and writes it to a temporary file next to the one you chose, renamed once the whole dump is in. A download that fails leaves nothing behind, and an existing file as it was. The dump stays gzip-compressed, as it is on the server.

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
| Restore                             | **Destructive** |

A backup is a change to the server itself, so it follows the rungs of the Server's own environment. A restore follows the rungs of the Project environment whose app it takes down. When you've saved the same machine as more than one Server, such as one for your login and one for the deploy user, it follows the strictest of their environments.

## What the server needs

- Root or passwordless sudo: without it, the tab says what to add, and reads nothing.
- systemd, and a system the Server page can change (see [Overview](./servers.md#overview)).
- MySQL, MariaDB or PostgreSQL on the server itself, running, with socket or peer authentication for its admin login. Or, for SQLite, the `sqlite3` package, and a database file the app's user owns.
- For a restore: a Laravel app, linked to the server as a Project environment, with `artisan` in its live release.

## Known limits

- **Socket or peer authentication only.** An engine whose admin login needs a password can't be backed up, nor can a database on another machine, such as a managed one.
- **Dumps stay on the server.** They don't survive losing it: [download](#download-a-dump) the ones you want to keep elsewhere.
- **Restores take down a Laravel app.** An app without `artisan` can't be put into maintenance mode, so its databases can't be restored from here.
- **A restore runs within the job's 30 minutes.** A database too large to dump and load in that time fails, and the job loads back what it held.
- **A restore loads into the same database.** It can't load a dump into another database, or a dump you took elsewhere.
- **The dumps a restore takes first aren't deleted for you.** Remove them with **Remove with dumps** or **Delete the dumps**.
- **Free space is checked only when you review a change.** The timer's own runs don't check it: keep an eye on **Disk** in the [Overview](./servers.md#overview), and set **Dumps to keep** to fit.
- **The same machine, by host.** Two saved Servers count as one machine when their host, port and jump hosts match, with the host compared as written. A Server saved by IP address and another by name for the same machine aren't recognised as one: a backup then follows only the environment of the Server you opened. Give both the same host.

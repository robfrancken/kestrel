# Snapshots

A snapshot keeps a local database as it was at a moment, so it can be put back: before a migration, after a branch site's migrate and seed, or whenever you want a known state to return to. {brand} also takes short-lived **rows snapshots** to show what one step of a test changed. Both are {brand}'s own, on your computer.

## What a snapshot keeps

| Database                                        | A snapshot is                                                                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| SQLite                                          | a copy of the file, made with SQLite's online backup while the site runs                                                  |
| PostgreSQL, when nothing else uses the database | a copy on the server, made with `CREATE DATABASE … TEMPLATE`, named `<database>__snap_<id>`: seconds for a local database |
| PostgreSQL, otherwise                           | a `pg_dump` file (custom format, without owners or privileges)                                                            |
| MySQL and MariaDB                               | a `mysqldump` or `mariadb-dump` file, in one transaction, with routines, triggers and events                              |

For the copy on a PostgreSQL server, {brand} ends its own sessions on the database first, such as your query tabs. It never ends another program's: if one is connected, the snapshot is a `pg_dump` instead, and the plan says why.

A **rows snapshot** holds each table's rows in key order, read through {brand}'s own sessions, at most 200 tables and 256 MB. Its diff shows each changed table's inserted, updated and deleted rows. A table without a primary key, or a framework's session table, is compared by its row count only.

## Where, and for how long

- **Files** are in the `snapshots` folder of {brand}'s data folder: the folder only you can read, each file only you can write. They aren't encrypted: they hold local development data.
- **Copies on a PostgreSQL server** stay on that server, under {brand}'s `__snap_` name. {brand} doesn't list them, or its other own databases, among the server's databases.
- **Snapshots you take** stay until you remove them.
- **Automatic snapshots**, after a branch site's seed or before a migration, keep the newest 3 per database (**Settings → Snapshots → Automatic snapshots kept per database**, 1 to 20). A new one's plan lists the older ones it removes.
- **Rows snapshots** go as soon as their diff is made, and a day after they were taken at most.
- **All snapshots** take at most 10 GiB together (**Settings → Snapshots → Space for snapshots**, 1 to 200). One that would pass it is refused, naming the largest ones to remove.

A snapshot left by an interrupted one, such as when {brand} quit while copying, is listed with **Left by an interrupted snapshot**, ready to remove.

## Restore

A restore puts a snapshot back into a database of the same engine. Every restore is one plan: it shows each statement and tool run, the target database and its environment, and whether it replaces it. Nothing runs until you confirm.

- **It replaces the whole target database.** Everything in it now goes, and only what the snapshot holds comes back, so {brand} asks you to type the database's name.
- **Only on your computer:** a restore writes only to a connection tagged Local or Development, linked only to local environments. A server's own databases (`postgres`, `template…`, `mysql`, `sys`, …) and {brand}'s own copies are never a target.
- **PostgreSQL** builds the restored copy under a name of its own first. Only once it's complete does {brand} end its own sessions on the target, drop it, and give the copy its name. If anything fails before that, the target is as it was.
- **MySQL and MariaDB** can't rename a database, so they drop the target and load the snapshot into it. {brand} checks that the snapshot's file, the tool and your sign-in are all there before it drops anything.
- **SQLite** replaces the file only while its connection is closed.
- **A copy on a server** restores only into a database on that same server.

Restores run through the target's [safe mode](./safety.md), as restores from a backup do, and show in the console log.

## The step diff {#step-diff}

A step diff shows what one step of a test changed in a branch site's database: each changed table, with its inserted rows, its updated rows (each changed column, before and after), and its deleted rows, by primary key. It opens read-only in {applet.database}, with nothing to run.

- **At most** 50 tables, 100 rows a table and 1 MB of text. Values are cut at 1 KiB. What was left out is counted.
- **Secret columns** (passwords, tokens, keys, PINs and the like) show as `[redacted]`, though their changes still show. One that is part of a table's primary key is kept on disk as it is, in the private folder, for a day at most.
- **A table is left out**, and counted, when a snapshot didn't read it, when its key or the key's type changed, or when it can't be compared reliably.
- **A dropped column** shows its new value as NULL. A table compared by its row count shows nothing when rows were added and removed in equal numbers.

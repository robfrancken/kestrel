# Services

A site's **services** are the programs it talks to: its database, Redis, a mail catcher. {applet.sites} runs them two ways:

- **Compose services**, through the project's own Docker Compose file (Laravel Sail's included), or one {brand} writes for you. They need Docker or Podman.
- **Native services**: MySQL, MariaDB, PostgreSQL, Redis and Mailpit, downloaded by {brand} and run on your computer with no container.

Services you already run yourself, such as with Lerd, DBngin or Homebrew, need nothing from {applet.sites}: the site's [database check](./running.md#checks) finds them on the host and port in `.env`.

## The Services tab

A site's **Services** tab lists its Compose services, and the native services its `.env` points at.

<DocsScreenshot name="sites-services" alt="shop’s Services tab: Docker with Compose 2.29.7, from compose.yaml, and mysql, redis and mailpit running" caption="A site’s Services tab" light-only />

### Compose services

The tab first says what runs the services: Docker, or Podman, with its Compose version. {brand} uses the one you installed (Docker Desktop, Docker Engine, OrbStack, Colima, Rancher Desktop or Podman) and never installs one. **Container runtime** in [Settings](../guide/settings.md#sites) picks Docker or Podman when you have both. If none is found, or its engine isn't running, the tab says so.

The services come from the recipe's compose file, when the [recipe](./recipe.md) names one, else from the project's `compose.yaml`, `compose.yml`, `docker-compose.yml` or `docker-compose.yaml`. For a Laravel Sail project, only its services start: the app itself runs on your computer, as every site does, never in Sail's container.

- **Start all** starts the services the recipe lists, or all of them; each service has its own **Start**, **Stop** and **Logs**. **Logs** reads a service's latest lines once.
- Starting services follows the **Run code** rung of [the safety ladder](../guide/safety.md), which allows it on local.
- **Published ports stay on this computer**: {brand} adds its own override file, outside the project, that moves each published port to `127.0.0.1`. That needs Compose 2.24.4 or later. With an older Compose, a start lists the ports **Other computers could reach**, and waits for **Start anyway**.
- Quitting {brand}, with **Stop sites when {brand} quits** on, stops only the services {brand} started. A service you started yourself keeps running.

{brand} reads the compose file without running it, and refuses one that uses `include` or `extends`, or YAML tags such as `!!binary`.

### Add services

A site with no compose file of its own gets **Add services…**. Pick any of **MySQL 8.4**, **Postgres 18**, **Redis 8** and **Mailpit**, which catches the mail the app sends. {brand} then:

- writes a compose file in its own data folder, never in the project, with the services' official images;
- gives each a port on `127.0.0.1`, from its usual one up (3306, 5432, 6379, and 1025 and 8025 for Mailpit);
- sets no password: MySQL's `root` has none, and Postgres trusts connections from your computer;
- shows the lines to add to `.env`, with **Copy the lines**. {brand} never changes your `.env`.

Adding services follows the **Provision** rung, which asks **Confirm** on local.

## Native services

**Native services**, a button at the top of the sidebar, lists the databases and mail catcher {brand} can run itself. Each comes from a [downloaded runtime](./php-and-node.md#managed-runtimes), runs with no container, listens on `127.0.0.1` only, and has no password. One of each serves every site on the computer: one MySQL 8.4, one PostgreSQL 18, and so on.

<DocsScreenshot name="sites-native" alt="The Native services panel: PostgreSQL 18 running, Mailpit running with 3 unread, MySQL 8.4 to install, and MariaDB 11.8 and Redis with no build here" caption="Native services" light-only />

| Service                  | macOS                            | Windows     | Linux       |
| ------------------------ | -------------------------------- | ----------- | ----------- |
| **MySQL 8.4**            | Apple silicon, macOS 15 or later | x64         | x64         |
| **MariaDB 11.8**         | —                                | x64         | x64         |
| **PostgreSQL 17 and 18** | Apple silicon and Intel          | x64         | x64 and Arm |
| **Valkey (Redis) 9**     | —                                | —           | x64 and Arm |
| **Mailpit 1**            | Apple silicon and Intel          | x64 and Arm | x64 and Arm |

The Linux builds need glibc: they don't run on Alpine. Where there's no build (—), the row reads **No build here**: add that service as a [Compose service](#add-services) from the site's **Services** tab instead.

### Using one

- **Install** downloads its runtime, after a confirmation that names its size, where it comes from and its licence. MariaDB's Linux build is large: about 1.4 GB once unpacked.
- **Start** and **Stop for all sites**. Stopping asks first, and names the sites that use the service: they lose it until it starts again, and its data stays. Starting follows the **Run code** rung, which allows it on local. Each service takes its usual port (3306, 5432, 6379, and 1025 for Mailpit's mail with 8025 for its page) when it's free, else the next free one, and keeps it.
- **Copy .env lines** copies what the site's `.env` needs, such as `DB_CONNECTION=pgsql`, `DB_HOST=127.0.0.1`, `DB_PORT=5432`, `DB_USERNAME=postgres` and an empty `DB_PASSWORD=`. {brand} never writes them for you.
- **Open in database** opens {applet.database}'s quick connect on the service, such as `postgres://postgres@127.0.0.1:5432`. Create the site's database there.
- **Open mail**, for Mailpit, opens its own page in your browser; the row shows how many messages are unread.
- **Logs** shows a service's last lines.

A site whose `.env` points at a native service that's stopped (`DB_HOST` on `127.0.0.1` with its port, or its `REDIS_PORT` or `MAIL_PORT`) starts it first. `DB_CONNECTION` says which kind: `mysql` starts MySQL, never MariaDB.

A service's data stays in {brand}'s data folder, in a folder only you can read. With **Stop sites when {brand} quits** on, quitting stops the services started since {brand} opened; after a crash, {brand} finds the ones still running again.

### Remove a service

**Remove** stops the service and forgets it. Its data stays, so installing and starting it again brings it back.

To delete the data too, tick **Delete its data too**, then type the service's id, such as `postgres-18`: every database in it goes, and this can't be undone. That follows the **Destructive** rung, which asks **Confirm** on local.

### No passwords {#no-passwords}

Native services, and the Compose services {brand} adds, have no password, so that sites need no secrets to reach them. The cost: **anything that can reach `127.0.0.1` on your computer can use them as their administrator**. That includes:

- every program you run;
- other user accounts on the same computer;
- containers, through `host.docker.internal`.

And as their administrator, a program can run commands as you, and write files where you can: PostgreSQL's `COPY … TO PROGRAM`, MySQL writing its general log into your home folder, or MariaDB's `DATA DIRECTORY`. Mailpit's page has no sign-in either. Valkey refuses to change its own settings or users, so it can't be opened to your network.

On a computer you share with other people, use a database server of your own with a password instead.

## Limits

- **Native builds where upstream makes them.** No MariaDB on macOS, no Redis on macOS or Windows, no MySQL on Linux Arm, and on a Mac, MySQL only on Apple silicon with macOS 15 or later.
- **Linux libraries.** A native build that needs a library your computer lacks says which, such as MySQL's `libaio` on Ubuntu 24.04 (the `libaio1t64` package). Valkey needs glibc 2.35 and OpenSSL 3.
- **Compose files** that use `include` or `extends` aren't read.

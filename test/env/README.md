# Test environment

Docker databases, SSH bastions, a PHP app server and a lab server for deploys, shared by every worktree on this machine (spec 04-quality.md §2).

```bash
pnpm test:env:up             # start (idempotent; takes a lock so worktrees take turns), SQL Server last
pnpm test:env:check          # verify every database, TLS and SSH path
pnpm test:env:status         # docker compose ps
pnpm test:env:swap-host-key  # new host keys for bastion-a (or pass bastion-b)
pnpm test:env:down           # stop — this affects every worktree
```

## Services

| Service       | Reach it at                                     | Notes                                                                                                                                                                                                                                  |
| ------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pg14          | 127.0.0.1:54314                                 | Postgres 14                                                                                                                                                                                                                            |
| pg18          | 127.0.0.1:54318                                 | Postgres 18, TLS                                                                                                                                                                                                                       |
| mysql80       | 127.0.0.1:33080                                 | MySQL 8.0                                                                                                                                                                                                                              |
| mysql84       | 127.0.0.1:33084                                 | MySQL 8.4, TLS                                                                                                                                                                                                                         |
| mysql9        | 127.0.0.1:33090                                 | MySQL 9.x                                                                                                                                                                                                                              |
| mariadb1011   | 127.0.0.1:33111                                 | MariaDB 10.11                                                                                                                                                                                                                          |
| mariadb118    | 127.0.0.1:33118                                 | MariaDB 11.8                                                                                                                                                                                                                           |
| mssql2022     | 127.0.0.1:31433                                 | SQL Server 2022 (CU27 GDR1, Developer edition), TLS, `sa`; its own profile, `mssql`. Its image is amd64 only: on Apple Silicon, Docker Desktop's Rosetta emulation must be on                                                          |
| bastion-a     | 127.0.0.1:22022                                 | SSH, first hop                                                                                                                                                                                                                         |
| bastion-b     | `bastion-b:22`, from bastion-a                  | SSH, second hop                                                                                                                                                                                                                        |
| pg-private    | `pg-private:5432`, from bastion-b               | Postgres 18, only through both bastions                                                                                                                                                                                                |
| mysql-private | `mysql-private:3306`, from bastion-b            | MySQL 8.4, only through both bastions                                                                                                                                                                                                  |
| libsql        | 127.0.0.1:38080, admin API 127.0.0.1:39090      | libSQL server (`libsql-server` v0.24.32, WP 5.7): Hrana over plain HTTP, namespaces (made and dropped through the admin API) and JWT auth                                                                                              |
| clickhouse    | 127.0.0.1:38123, HTTPS 127.0.0.1:38443          | ClickHouse 26.8.36.3 (Alpine, WP 5.5), 512 MB: the HTTP interface, and HTTPS with the test CA's server certificate. `suite` signs in with `SUITE_PG_PASSWORD` and manages access; `suite_ro1` has the same password and `readonly = 1` |
| cockroachdb   | 127.0.0.1:36257                                 | CockroachDB v25.4.18 (WP 5.6), a secure single node: `suite` signs in with `SUITE_PG_PASSWORD` over TLS; `root` uses the node's client certificate inside the container                                                                |
| php-app       | 127.0.0.1:22023, or `php-app:22` from bastion-a | SSH; PHP 8.3 (with `pdo_mysql` and `pdo_pgsql`) and the fixture Laravel app at `/var/www/app`, also reachable as `/var/www/current`; the deploy fixture's repository `/srv/git/app.git` and `/srv/deploy`                              |
| server-lab    | 127.0.0.1:22024                                 | SSH; Ubuntu 24.04 with nginx, PHP 8.3-FPM, Supervisor and cron under supervisord, and passwordless sudo for `suite`; also a deploy target (git, curl, Composer)                                                                        |

Credentials are test-only values in [.env](.env). The superusers are `postgres`, `root` and SQL Server's `sa`, whose password is `SUITE_MSSQL_PASSWORD`. SQL Server refuses to start with a password outside its policy: at least 8 characters, from three of upper case, lower case, digits and symbols (`test/compose.test.js` checks it).

## Keys and certificates

`pnpm test:env:up` generates them once into `~/.suite-test-env` (override with `SUITE_TEST_ENV_HOME`). Every worktree uses the same folder, because they share the containers.

- `tls/ca.crt` signs `tls/server.crt` (valid for `localhost`, `127.0.0.1`, `pg18`, `mysql84`) and `tls/client.crt`. `tls/other-ca.crt` is an unrelated CA for negative tests.
- `clickhouse` serves HTTPS with that certificate and its key (`config/clickhouse/https.xml`). Tests verify it with `tls/ca.crt` (`testCaFile()` from `@suite/test-env`, TLS `verify-full` at 127.0.0.1). On a new container, `config/clickhouse/users.sh` makes `suite_ro1`, passing the container's own password as a query parameter, so no file holds it.
- `mssql/mssql.conf` gives `mssql2022` that certificate and its key, with TLS 1.2 and encryption optional (`forceencryption = 0`), so a client may connect with or without TLS.
- `ssh/id_ed25519`, `ssh/id_rsa` and `ssh/id_ed25519_encrypted` (passphrase `SUITE_KEY_PASSPHRASE`) log in as `suite` on both bastions. `suite` also accepts its password.
- `suite2fa` logs in with keyboard-interactive only: its password, then a one-time code from the TOTP secret `SUITE_TOTP_SECRET`.
- `php-app` and `server-lab` accept `suite` with the same keys and password (no two-factor user).
- `hostkeys/<server>/` holds the host keys of each bastion, of `php-app` and of `server-lab`.
- `cockroach/certs/` is the CockroachDB node's own: on its first start the image makes a CA, a node certificate for `127.0.0.1` and `root`'s and `suite`'s client certificates there. Tests verify the node with `cockroach/certs/ca.crt` (`cockroachCaFile()` from `@suite/test-env`, TLS `verify-full` at 127.0.0.1). A new container starts from an empty folder, so the CA changes whenever the container is recreated. The image pastes `SUITE_PG_PASSWORD` into SQL unescaped, so `pnpm test:env:check` refuses one with a quote.
- `libsql/jwt-private.pem` and `libsql/jwt-public.pem` are the Ed25519 key pair `libsql` checks tokens with; only the public key is mounted. `libsqlToken()` from `@suite/test-env` signs a token for every namespace (`{ readOnly: true }` for a read-only one). A request without a token gets 401.

Connect by hand:

```bash
ssh -i ~/.suite-test-env/ssh/id_ed25519 -p 22022 suite@127.0.0.1
ssh -i ~/.suite-test-env/ssh/id_ed25519 -J suite@127.0.0.1:22022 suite@bastion-b
ssh -i ~/.suite-test-env/ssh/id_ed25519 -p 22023 suite@127.0.0.1
ssh -i ~/.suite-test-env/ssh/id_ed25519 -p 22024 suite@127.0.0.1
```

## PHP app server

`php-app` runs the code runner's tests against a real server (run-code spec §7). Its build context is the fixture app in `packages/core/test/code/fixtures/laravel` (the Dockerfile stays in `php-app/`; its entrypoint and sshd config are mounted from there at run time, so Compose before 2.17 can build it). The image copies the app to `/var/www/app`, drops any local `vendor/` and SQLite files, then runs `composer install --no-dev` and `php artisan migrate:fresh --seed --force`. It adds `pdo_mysql` and `pdo_pgsql`, so scratchpads can define connections to `pg18`, `mysql84` and `mariadb118` (their Compose host names, port 5432 or 3306), and a `/var/www/current` symlink to the app, like a deploy behind a `current` link. The entrypoint gives `suite` write access to `database/`, `storage/` and `bootstrap/cache/`. Runs change the seeded SQLite data, so after editing the fixture run `pnpm test:env:up` again to rebuild it, and `docker rm -f suite-test-php-app-1 && pnpm test:env:up` resets the data.

It also serves the deploy applet's tests (deploy applet design §5):

- **Tools:** `git` and `curl`, which the deploy stages run on the server.
- **Repository:** a bare repository, `/srv/git/app.git`, whose `main` holds the fixture app's committed files plus `public/up` (the health check's `200`), as one commit. Recipes in tests use `repository: "/srv/git/app.git"`, so no test reaches a real git host. Tests add commits by cloning it **on the server over SSH**, committing and pushing to a branch of their own, so no local git is needed.
- **Deploy folder:** `/srv/deploy`, writable by `suite`. Each test deploys to its own `/srv/deploy/<test id>`, so parallel workers never share a lock.
- **Composer cache:** the image's `composer install` fills `/srv/composer-cache`, and `/etc/profile.d/composer-cache.sh` sets `COMPOSER_CACHE_DIR` for login shells, so a release's `composer install --prefer-dist` doesn't depend on Packagist.
- **Health checks:** PHP's built-in server listens on `127.0.0.1:8080` inside the container, as `suite` (never root), with `php-app/router.php`. `http://<test id>.deploy.test:8080/<file>` serves `/srv/deploy/<test id>/current/public/<file>`, and answers `503` while there's no release, so each test's health check runs for real against its own release.

## Lab server

`server-lab` is where the deploy applet's Server page changes a real server (deploy Phase 2 plan PR 17): `packages/core/test/integration/deploy-server.integration.test.ts`, `deploy-fleet.integration.test.ts` and `e2e/specs/deploy-server.spec.ts`. It is Ubuntu 24.04, pinned by digest, built from `server-lab/`:

- **Services:** supervisord is the container's init (`server-lab/supervisord.conf`). It runs sshd, nginx, PHP 8.3-FPM and cron, and reads the Supervisor programs that workers change sets write to `/etc/supervisor/conf.d`. A `systemctl` shim (`server-lab/systemctl`) maps systemd's verbs onto it: `is-active` reads the processes, `start`, `stop`, `restart` and `reload` go through supervisorctl (or `nginx -s reload`), and any other unit, such as `redis-server` once a change set installs it, through its `/etc/init.d` script. Test-only: never install the shim on a real server.
- **Access:** `suite` has passwordless sudo, for that user only (`/etc/sudoers.d/server-lab-test-user`), as change sets run `sudo -n -- <argv>`. It shares `php-app`'s sshd config.
- **A deploy target too:** git, curl and Composer, and `/srv/deploy` and `/srv/git` writable by `suite`. Tests deploy to their own `/srv/deploy/<test id>`. The several-Servers tests make a repository at the same `/srv/git/<test id>.git` on `php-app` and `server-lab`, with fixed names and dates, so its commits have the same SHAs on both.
- **Port 80** stays inside the container: tests ask nginx with `curl -H 'Host: <test id>.lab.test' http://127.0.0.1/` over SSH.
- **What it can't do:** ufw can't change a container's firewall, and Let's Encrypt can't reach it, so the firewall's lockout guard and issuing a certificate are manual checks (`e2e/manual-checks.yaml`, DEPLOY-28 and DEPLOY-25). certbot is installed, so a TLS change set's plan and the certificate list still run. Installing a service (Redis) needs the network for apt.
- **Reset:** changes stay in the container: `docker rm -f suite-test-server-lab-1 && pnpm test:env:up` starts it fresh.

It also serves the monitor applet's reads (monitor applet design §6): `packages/core/test/integration/monitor-remote.integration.test.ts` and `e2e/specs/monitor.spec.ts`. The image's `monitor-setup.sh` and `apt-test-repo.sh` add these at build time:

- **The monitor app:** a Laravel-shaped app at `/srv/monitor-app`, found through nginx alone, without the deploy applet. It has an `artisan` stub (it answers `--version` with `Laravel Framework 8.0.0` and runs nothing else), `public/index.php`, a `.env`, and, for Phase 2's vulnerability scan, `vendor/composer/installed.json` with `laravel/framework` 8.0.0 and `package-lock.json` with `lodash` 4.17.15, both versions with published advisories. The image writes the `.env` and both lockfiles, so the repository holds no lockfile a scanner would take for this project's.
- **Its nginx site** (`server-lab/monitor.test.conf`, enabled in `/etc/nginx/sites-enabled`): `server_name monitor.test`, `root /srv/monitor-app/public`, PHP through the PHP 8.3-FPM pool, logs in `/var/log/nginx/monitor.access.log` and `monitor.error.log`. It listens on **port 8080**, inside the container only, so the deploy tests' sites on port 80 never meet it. Tests ask it over SSH: `curl -H 'Host: monitor.test' http://127.0.0.1:8080/fail`. `/` answers `200`; `/fail` answers `500` and appends a `RuntimeException` to the app's log; anything else is `404`.
- **The app's log**, `/srv/monitor-app/storage/logs/laravel.log`: `storage/logs` belongs to `www-data`, group-writable and setgid, and the entrypoint adds `suite` to `www-data`, so PHP-FPM and `suite` both append to the log, and `suite` can rename it to test a rotation. The `.env` is `root:www-data` 0640: `suite` reads it, so the monitor masks the log with it on the server.
- **`suite-monitor-exception`** (`/usr/local/bin`): `suite` runs it to append one known exception to that log, in Laravel's format (`[<now, UTC>] production.ERROR: Undefined variable $order …` with the JSON context, `[stacktrace]` and seven frames). Every call writes the same exception, so the monitor groups them as one.
- **The test secret:** `MONITOR_TEST_SECRET=suite-test-secret-4242` in the `.env`, a test-only value. `suite-monitor-exception` writes it into the exception's message, so a test can prove it arrives masked (`****`).
- **`suite-ro`:** a second login with the same authorized keys as `suite` (the entrypoint installs them), no password, no sudo, and in neither `adm` nor `systemd-journal`, to show the monitor's access gaps. nginx's logs are `root:adm` 0640 in a `root:adm` 0755 folder, as on Ubuntu, so `suite-ro` can't read them, and `suite` reads them only as root, through its passwordless sudo. `suite-ro` can't read the app's `.env` either.
- **A pending security update:** a local apt repository at `file:/srv/apt-test` with a `noble-security` suite (unsigned, so the source in `/etc/apt/sources.list.d/suite-test.list` says `[trusted=yes]`) holding `suite-dummy` 1.1, a test-only package, while 1.0 is installed. `/var/lib/apt/lists` holds that source's lists alone, so `apt-get -s dist-upgrade` needs no network and lists `Inst suite-dummy [1.0] (1.1 suite-test:24.04/noble-security [all])`. The build fails if it doesn't. The deploy applet's audit counts it as a waiting security update too. A full `apt-get update`, as a change set that installs a service runs, adds Ubuntu's lists and their updates.

## Rocky server

`server-rocky` is where the monitor applet's dnf reads run against a real RHEL-family system (monitor applet design §6, D13): `packages/core/test/integration/monitor-remote.integration.test.ts`. It is Rocky Linux 9 (`rockylinux/rockylinux:9`; its digest is still to be pinned, see the TODO in `server-rocky/Dockerfile`), built from `server-rocky/`, and published on `127.0.0.1:22025`:

- **Access:** `suite` logs in with the same keys as on the other servers, and with keys only: its own sshd config (`server-rocky/sshd_config`) refuses passwords, and `suite` has none. It has passwordless sudo, for that user only (`/etc/sudoers.d/server-rocky-test-user`). Its host keys are in `hostkeys/server-rocky/`.
- **A pending security update:** a local dnf repository at `file:///srv/dnf-test` (`/etc/yum.repos.d/suite-test.repo`, unsigned) holds `suite-dummy` 1.1, a test-only package, while 1.0 is installed. Its `updateinfo.xml` marks 1.1 as a security update (`SUITE-2026:0001`, Important). The image builds both RPMs from `server-rocky/suite-dummy.spec` in a stage of its own, so it carries no `rpm-build`.
- **No network for dnf:** once the packages are in, `dnf-test-repo.sh` switches Rocky's own repositories off and fills dnf's system cache with the local repository alone, so `dnf -C -q check-update` (exit 100) and `dnf -C -q updateinfo list --security --available` list `suite-dummy` 1.1 as any login, with no network. The build fails if they don't. Installing anything more needs Rocky's repositories switched back on.
- **Services:** nginx (its default site on port 80, inside the container only) and PHP-FPM run beside sshd, started by the entrypoint. systemd isn't the container's init and there is no supervisor, so `systemctl` reads no units (neither `list-units` nor `is-active` is expected to work), and nothing restarts nginx or PHP-FPM if they stop: `docker compose -p suite-test restart server-rocky` does.
- **Reset:** `docker rm -f suite-test-server-rocky-1 && pnpm test:env:up` starts it fresh.

## Test databases

Tests name their databases with `testDatabaseName()` from `@suite/test-env` (`suite_<yyMMddHHmm><4 random>_<suite>`) and drop them when done. `pnpm test:env:up` drops any left behind for more than 24 hours. It never touches any other database. It reaches SQL Server through `tedious` from the host, over TLS checked with the test CA, so the password is never on a command line, and ClickHouse through its HTTP interface (`clickhouseQuery()` from `@suite/test-env`), with Basic auth.

## Notes

- **Resources:** all containers together need about 5 GB of RAM (the CockroachDB node takes about 0.5 GB, ClickHouse at most 512 MB), and SQL Server 2 GB more (`MSSQL_MEMORY_LIMIT_MB`).
- **SQL Server and CockroachDB in profiles of their own:** `pnpm test:env:up` starts the other services and waits for them first, then starts `mssql2022` and then `cockroachdb`, waiting for each apart, so one that doesn't start (under Rosetta SQL Server takes a minute or two) leaves the others up. `up` then prints a `FAIL` line for each and exits non-zero. `pnpm test:env:check` gives each its own lines; `status` and `down` include them. Their logs: `docker compose -p suite-test logs mssql2022` (or `cockroachdb`). `up` refuses a `SUITE_PG_PASSWORD` with a quote before it starts anything.
- **Which worktree's config wins:** the environment follows the compose file of the worktree that last ran `pnpm test:env:up`. Change `test/env` only in the work packages that own it.
- **Hard-coded user names:** `suite` and `suite2fa` also appear in `ssh/sshd_config`.
- **`suite2fa` check fails with "All configured authentication methods failed":** if `pnpm test:env:check` is otherwise green and `bastion-a`'s log shows `PAM: Authentication failure for suite2fa`, it's rarely a wrong secret and usually not live clock drift — compare `date -u +%s` on the host with the same command via `docker exec` in the bastion to rule that out. More often, Docker Desktop's VM clock fell behind and resynced while the host was asleep, which leaves a `RESETTING_TIME_SKEW` line in `suite2fa`'s `.google_authenticator` file inside `bastion-a`; once that line is there, `pam_google_authenticator` keeps rejecting codes even after the clocks agree again. Check for it by reading that file inside the container. `pnpm test:env:up` won't clear it, since it leaves an already-running container alone — `docker compose -p suite-test restart bastion-a` does, because the bastion's entrypoint rewrites the secret file on every start.

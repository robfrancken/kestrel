#!/bin/bash
# server-lab's additions for the monitor applet's reads (monitor applet design §6), run once at image build time from
# the files the Dockerfile copies beside it:
# - the monitor app, /srv/monitor-app: a Laravel-shaped app (an `artisan` stub beside `public/`) with a `.env` holding
#   a test secret, and lockfiles naming known-vulnerable versions for Phase 2, served by nginx on port 8080 inside the
#   container (monitor.test.conf), so deploy's sites on port 80 never meet it;
# - nginx's logs as Ubuntu keeps them, root:adm 0640 in a root:adm 0755 folder: only `adm` and root read them;
# - suite-monitor-exception, which appends a known exception to the app's log;
# - suite-ro, a second login with no sudo and in neither `adm` nor `systemd-journal`, to show the monitor's access gaps
#   (the entrypoint gives it the SSH user's authorized keys).
# The SSH user (made by the entrypoint, which also adds it to www-data) can append to the app's log and read its .env,
# as a deploy user in the web server's group would. Test-only: every value here is a fixture.
set -euo pipefail

src=$(cd "$(dirname "$0")" && pwd)
app=/srv/monitor-app

# ── The app ──────────────────────────────────────────────────────────────────────────────────────────────────────────

install -d -o root -g root -m 0755 "$app" "$app/public" "$app/vendor" "$app/vendor/composer"
install -o root -g root -m 0755 "$src/monitor-app/artisan" "$app/artisan"
install -o root -g root -m 0644 "$src/monitor-app/public/index.php" "$app/public/index.php"
php -l "$app/artisan" >/dev/null
php -l "$app/public/index.php" >/dev/null

# The .env: PHP-FPM (www-data) and the SSH user read it; suite-ro doesn't, so its app source is masked by shape only.
# MONITOR_TEST_SECRET is what suite-monitor-exception writes into the log; the key is a fixed test value.
{
  printf 'APP_NAME=MonitorTestApp\n'
  printf 'APP_ENV=production\n'
  printf 'APP_KEY=base64:%s\n' "$(printf '%s' 'suite-test-app-key-not-a-secret!' | base64)"
  printf 'APP_DEBUG=false\n'
  printf 'APP_URL=http://monitor.test:8080\n'
  printf 'LOG_CHANNEL=single\n'
  printf 'MONITOR_TEST_SECRET=suite-test-secret-4242\n'
} > "$app/.env"
chown root:www-data "$app/.env"
chmod 0640 "$app/.env"

# Lockfiles for Phase 2's vulnerability scan: laravel/framework 8.0.0 and lodash 4.17.15 both have published advisories.
# They are written here, not committed as files, so no repository scanner reports them as this project's dependencies.
# Each names where it came from, Packagist and npm's registry, as Composer and npm write them: the inventory sends only
# a package that came from its ecosystem's public registry (monitor applet design §4.6 step 2).
cat > "$app/vendor/composer/installed.json" <<'JSON'
{
    "packages": [
        {
            "name": "laravel/framework",
            "version": "v8.0.0",
            "version_normalized": "8.0.0.0",
            "type": "library",
            "notification-url": "https://packagist.org/downloads/",
            "install-path": "../laravel/framework"
        }
    ],
    "dev": false,
    "dev-package-names": []
}
JSON
cat > "$app/package-lock.json" <<'JSON'
{
  "name": "monitor-app",
  "version": "1.0.0",
  "lockfileVersion": 3,
  "requires": true,
  "packages": {
    "": {
      "name": "monitor-app",
      "version": "1.0.0",
      "dependencies": {
        "lodash": "4.17.15"
      }
    },
    "node_modules/lodash": {
      "version": "4.17.15",
      "resolved": "https://registry.npmjs.org/lodash/-/lodash-4.17.15.tgz"
    }
  }
}
JSON
chmod 0644 "$app/vendor/composer/installed.json" "$app/package-lock.json"

# storage/logs belongs to www-data, setgid so every log in it keeps that group, and group-writable: PHP-FPM and the
# SSH user both append to laravel.log, and the SSH user can rename it to test a rotation.
install -d -o www-data -g www-data -m 2775 "$app/storage" "$app/storage/logs"
install -o www-data -g www-data -m 0664 /dev/null "$app/storage/logs/laravel.log"

install -o root -g root -m 0755 "$src/suite-monitor-exception" /usr/local/bin/suite-monitor-exception

# ── nginx ────────────────────────────────────────────────────────────────────────────────────────────────────────────

install -o root -g root -m 0644 "$src/monitor.test.conf" /etc/nginx/sites-available/monitor.test.conf
ln -sfn /etc/nginx/sites-available/monitor.test.conf /etc/nginx/sites-enabled/monitor.test.conf

# Made before nginx first opens them, which keeps an existing file's owner and mode.
install -d -o root -g adm -m 0755 /var/log/nginx
for log in access error monitor.access monitor.error; do
  install -o root -g adm -m 0640 /dev/null "/var/log/nginx/$log.log"
done
nginx -t -q

# ── suite-ro ─────────────────────────────────────────────────────────────────────────────────────────────────────────

# A key-only login: `*` is no password, unlike useradd's `!`, which reads as a locked account. No sudoers entry, and
# only its own group.
useradd --create-home --shell /bin/bash suite-ro
usermod -p '*' suite-ro
if id -nG suite-ro | tr ' ' '\n' | grep -qxE 'adm|systemd-journal|sudo|www-data'; then
  echo "suite-ro must be in none of adm, systemd-journal, sudo and www-data" >&2
  exit 1
fi

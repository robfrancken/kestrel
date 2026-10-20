#!/bin/sh
# Prepares the SSH user, keys and sshd config, lets that user write the app's database and caches and the deploy fixture's
# repository and folder, starts the health-check web server, then runs sshd in the foreground.
set -eu

id "$SUITE_SSH_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$SUITE_SSH_USER"
echo "$SUITE_SSH_USER:$SUITE_SSH_PASSWORD" | chpasswd

# Host keys and authorized keys come from the shared generated folder; sshd insists on root ownership and tight modes.
for key in /run/hostkeys-src/ssh_host_*_key; do
  install -m 600 -o root -g root "$key" "/etc/ssh/hostkeys/$(basename "$key")"
  install -m 644 -o root -g root "$key.pub" "/etc/ssh/hostkeys/$(basename "$key").pub"
done
install -m 644 -o root -g root "/run/authorized-keys-src/$SUITE_SSH_USER" "/etc/ssh/authorized_keys/$SUITE_SSH_USER"
install -m 644 -o root -g root /run/php-app-src/sshd_config /etc/ssh/sshd_config

# Runs over SSH write the SQLite files (and SQLite its journal next to them), logs and caches.
app=/var/www/app
chown -R "$SUITE_SSH_USER:$SUITE_SSH_USER" "$app/database" "$app/storage" "$app/bootstrap/cache"

# Deploys (deploy applet design §5): tests push to the bare repository and deploy into /srv/deploy/<test id>. The
# router answers http://<test id>.deploy.test:8080 from /srv/deploy/<test id>/current/public, or 503 with no release.
chown -R "$SUITE_SSH_USER:$SUITE_SSH_USER" /srv/git /srv/deploy
# The web server runs as the SSH user, never root: it serves only what deploys put under /srv/deploy.
su -s /bin/sh -c 'exec php -S 127.0.0.1:8080 /run/php-app-src/router.php' "$SUITE_SSH_USER" >/dev/null 2>&1 &

exec /usr/sbin/sshd -D -e

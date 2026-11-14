#!/bin/sh
# server-rocky's start (test/env/server-rocky): the SSH user, key-only, with passwordless sudo for that user only (the
# monitor's root reads are `sudo -n -- <argv>`); sshd's host keys and config; then PHP-FPM and nginx in the background
# and sshd in the foreground. There is no systemd and no supervisor: nothing restarts nginx or PHP-FPM if they stop,
# and `docker compose -p suite-test restart server-rocky` starts them again.
set -eu

id "$SUITE_SSH_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$SUITE_SSH_USER"
# No password: `*`, unlike useradd's `!!`, isn't a locked account. sshd takes keys only (sshd_config).
usermod -p '*' "$SUITE_SSH_USER"

# Host keys and authorized keys come from the shared generated folder; sshd insists on root ownership and tight modes.
for key in /run/hostkeys-src/ssh_host_*_key; do
  install -m 600 -o root -g root "$key" "/etc/ssh/hostkeys/$(basename "$key")"
  install -m 644 -o root -g root "$key.pub" "/etc/ssh/hostkeys/$(basename "$key").pub"
done
install -m 644 -o root -g root "/run/authorized-keys-src/$SUITE_SSH_USER" "/etc/ssh/authorized_keys/$SUITE_SSH_USER"
install -m 600 -o root -g root /run/sshd-src/sshd_config /etc/ssh/sshd_config

printf '%s ALL=(ALL:ALL) NOPASSWD: ALL\n' "$SUITE_SSH_USER" > /etc/sudoers.d/server-rocky-test-user
chmod 0440 /etc/sudoers.d/server-rocky-test-user
visudo -cf /etc/sudoers.d/server-rocky-test-user >/dev/null

# systemd clears these as it boots; a container never boots, so make sure neither refuses the login.
rm -f /run/nologin /etc/nologin
mkdir -p /run/php-fpm
/usr/sbin/php-fpm --daemonize
/usr/sbin/nginx
exec /usr/sbin/sshd -D -e

#!/bin/sh
# server-lab's start (test/env/server-lab): the SSH user, with its password, keys and passwordless sudo (for that user
# only: change sets run `sudo -n -- <argv>`, deploy Phase 2 plan §3.3), sshd's host keys and config, and the folders
# the deploy tests use; then supervisord, which runs sshd, nginx, PHP-FPM and cron in the foreground.
# For the monitor applet's reads (monitor applet design §6): the SSH user joins www-data, and suite-ro, the read-only
# login monitor-setup.sh made, gets the same authorized keys.
set -eu

id "$SUITE_SSH_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$SUITE_SSH_USER"
echo "$SUITE_SSH_USER:$SUITE_SSH_PASSWORD" | chpasswd
# www-data owns the monitor app's storage/logs and reads its .env (/srv/monitor-app): in that group, as a deploy user
# would be, the SSH user can run suite-monitor-exception and the monitor can mask the log with the .env.
usermod -aG www-data "$SUITE_SSH_USER"

# Host keys and authorized keys come from the shared generated folder; sshd insists on root ownership and tight modes.
for key in /run/hostkeys-src/ssh_host_*_key; do
  install -m 600 -o root -g root "$key" "/etc/ssh/hostkeys/$(basename "$key")"
  install -m 644 -o root -g root "$key.pub" "/etc/ssh/hostkeys/$(basename "$key").pub"
done
install -m 644 -o root -g root "/run/authorized-keys-src/$SUITE_SSH_USER" "/etc/ssh/authorized_keys/$SUITE_SSH_USER"
# suite-ro logs in with the same keys; it has no password, no sudo and neither adm nor systemd-journal.
install -m 644 -o root -g root "/run/authorized-keys-src/$SUITE_SSH_USER" /etc/ssh/authorized_keys/suite-ro
install -m 644 -o root -g root /run/sshd-src/sshd_config /etc/ssh/sshd_config

printf '%s ALL=(ALL:ALL) NOPASSWD: ALL\n' "$SUITE_SSH_USER" > /etc/sudoers.d/server-lab-test-user
chmod 0440 /etc/sudoers.d/server-lab-test-user
visudo -cf /etc/sudoers.d/server-lab-test-user >/dev/null

# Each test deploys to its own /srv/deploy/<test id> from its own /srv/git/<test id>.git.
mkdir -p /run/sshd /run/php /var/log/supervisor /srv/deploy /srv/git
chown "$SUITE_SSH_USER:$SUITE_SSH_USER" /srv/deploy /srv/git

exec /usr/bin/supervisord -c /etc/supervisor/supervisord.conf

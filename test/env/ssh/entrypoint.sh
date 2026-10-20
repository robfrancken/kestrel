#!/bin/sh
# Prepares users, keys and the TOTP secret, then runs sshd in the foreground.
set -eu

ensure_user() { # <name> <password>
  id "$1" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$1"
  echo "$1:$2" | chpasswd
}
ensure_user "$SUITE_SSH_USER" "$SUITE_SSH_PASSWORD"
ensure_user "$SUITE_2FA_USER" "$SUITE_2FA_PASSWORD"

# Host keys and authorized keys come from the shared generated folder; sshd insists on root ownership and tight modes.
for key in /run/hostkeys-src/ssh_host_*_key; do
  install -m 600 -o root -g root "$key" "/etc/ssh/hostkeys/$(basename "$key")"
  install -m 644 -o root -g root "$key.pub" "/etc/ssh/hostkeys/$(basename "$key").pub"
done
install -m 644 -o root -g root "/run/authorized-keys-src/$SUITE_SSH_USER" "/etc/ssh/authorized_keys/$SUITE_SSH_USER"

# TOTP secret for the two-factor user (google-authenticator file format). No RATE_LIMIT line, so tests may log in
# as often as they like, and a correct code changes nothing in the file. With RATE_LIMIT every login rewrites the file,
# and pam_google_authenticator denies a login whose rewrite finds another login changed the file first, so two tests
# logging in at once could fail with the right code.
secret_file="/home/$SUITE_2FA_USER/.google_authenticator"
printf '%s\n" WINDOW_SIZE 3\n" TOTP_AUTH\n' "$SUITE_TOTP_SECRET" > "$secret_file"
chown "$SUITE_2FA_USER:$SUITE_2FA_USER" "$secret_file"
chmod 400 "$secret_file"

exec /usr/sbin/sshd -D -e

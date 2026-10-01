#!/bin/sh
# Prepares users, keys and the TOTP secret, then runs sshd in the foreground.
set -eu

ensure_user() { # <name> <password>
  id "$1" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$1"
  echo "$1:$2" | chpasswd
}
ensure_user "$FT_SSH_USER" "$FT_SSH_PASSWORD"
ensure_user "$FT_2FA_USER" "$FT_2FA_PASSWORD"

# Host keys and authorized keys come from the shared generated folder; sshd insists on root ownership and tight modes.
for key in /run/hostkeys-src/ssh_host_*_key; do
  install -m 600 -o root -g root "$key" "/etc/ssh/hostkeys/$(basename "$key")"
  install -m 644 -o root -g root "$key.pub" "/etc/ssh/hostkeys/$(basename "$key").pub"
done
install -m 644 -o root -g root "/run/authorized-keys-src/$FT_SSH_USER" "/etc/ssh/authorized_keys/$FT_SSH_USER"

# TOTP secret for the two-factor user (google-authenticator file format). RATE_LIMIT allows many test logins.
secret_file="/home/$FT_2FA_USER/.google_authenticator"
printf '%s\n" RATE_LIMIT 100 30\n" WINDOW_SIZE 3\n" TOTP_AUTH\n' "$FT_TOTP_SECRET" > "$secret_file"
chown "$FT_2FA_USER:$FT_2FA_USER" "$secret_file"
chmod 400 "$secret_file"

exec /usr/sbin/sshd -D -e

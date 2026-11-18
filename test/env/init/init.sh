#!/bin/sh
# Generates the test environment's TLS certificates, SSH client keys and SSH server host keys into /out.
# Idempotent: existing files are kept. Usage: init.sh [swap-host-keys <bastion>]
set -eu
apk add --no-cache openssl openssh-keygen >/dev/null

OUT=/out
mkdir -p "$OUT/tls" "$OUT/ssh/authorized_keys" "$OUT/hostkeys"

make_ca() { # <name> <subject>
  [ -f "$OUT/tls/$1.crt" ] && return 0
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "$2" \
    -keyout "$OUT/tls/$1.key" -out "$OUT/tls/$1.crt" >/dev/null 2>&1
}

make_cert() { # <name> <subject> <extensions>
  [ -f "$OUT/tls/$1.crt" ] && return 0
  openssl req -newkey rsa:2048 -nodes -subj "$2" -keyout "$OUT/tls/$1.key" -out "$OUT/tls/$1.csr" >/dev/null 2>&1
  printf '%s\n' "$3" > "$OUT/tls/$1.ext"
  openssl x509 -req -in "$OUT/tls/$1.csr" -CA "$OUT/tls/ca.crt" -CAkey "$OUT/tls/ca.key" -CAcreateserial \
    -days 3650 -sha256 -extfile "$OUT/tls/$1.ext" -out "$OUT/tls/$1.crt" >/dev/null 2>&1
  rm -f "$OUT/tls/$1.csr" "$OUT/tls/$1.ext"
}

make_host_keys() { # <ssh server>
  dir="$OUT/hostkeys/$1"
  mkdir -p "$dir"
  [ -f "$dir/ssh_host_ed25519_key" ] || ssh-keygen -q -t ed25519 -N '' -C "$1" -f "$dir/ssh_host_ed25519_key"
  [ -f "$dir/ssh_host_rsa_key" ] || ssh-keygen -q -t rsa -b 3072 -N '' -C "$1" -f "$dir/ssh_host_rsa_key"
}

hand_back() {
  if [ -n "${HOST_UID:-}" ] && [ -n "${HOST_GID:-}" ]; then chown -R "$HOST_UID:$HOST_GID" "$OUT"; fi
}

if [ "${1:-}" = "swap-host-keys" ]; then
  bastion="${2:?usage: init.sh swap-host-keys <bastion>}"
  rm -rf "$OUT/hostkeys/$bastion"
  make_host_keys "$bastion"
  hand_back
  exit 0
fi

make_ca ca "/CN=Suite test CA"
make_ca other-ca "/CN=unrelated test CA"
make_cert server "/CN=localhost" "subjectAltName=DNS:localhost,IP:127.0.0.1,DNS:pg18,DNS:mysql84
extendedKeyUsage=serverAuth"
make_cert client "/CN=suite" "extendedKeyUsage=clientAuth"

[ -f "$OUT/ssh/id_ed25519" ] || ssh-keygen -q -t ed25519 -N '' -C suite@suite-test -f "$OUT/ssh/id_ed25519"
[ -f "$OUT/ssh/id_rsa" ] || ssh-keygen -q -t rsa -b 3072 -N '' -C suite@suite-test -f "$OUT/ssh/id_rsa"
# A kept key whose passphrase no longer matches .env is replaced.
if [ -f "$OUT/ssh/id_ed25519_encrypted" ] &&
  ! ssh-keygen -y -P "$SUITE_KEY_PASSPHRASE" -f "$OUT/ssh/id_ed25519_encrypted" >/dev/null 2>&1; then
  rm -f "$OUT/ssh/id_ed25519_encrypted" "$OUT/ssh/id_ed25519_encrypted.pub"
fi
[ -f "$OUT/ssh/id_ed25519_encrypted" ] ||
  ssh-keygen -q -t ed25519 -N "$SUITE_KEY_PASSPHRASE" -C suite@suite-test -f "$OUT/ssh/id_ed25519_encrypted"
cat "$OUT/ssh/id_ed25519.pub" "$OUT/ssh/id_rsa.pub" "$OUT/ssh/id_ed25519_encrypted.pub" > "$OUT/ssh/authorized_keys/suite"

make_host_keys bastion-a
make_host_keys bastion-b
make_host_keys php-app
make_host_keys server-lab
make_host_keys server-rocky

# SQL Server (mssql2022) reads its TLS settings from mssql.conf. The paths are where docker-compose.yml mounts
# tls/server.crt and tls/server.key; the server runs as the image's mssql user (uid 10001), which reads them as others.
mkdir -p "$OUT/mssql"
cat > "$OUT/mssql/mssql.conf" <<'EOF'
[network]
tlscert = /var/opt/mssql/tls/server.crt
tlskey = /var/opt/mssql/tls/server.key
tlsprotocols = 1.2
forceencryption = 0
EOF
chmod 644 "$OUT/mssql/mssql.conf"

# The database servers read these as non-root users. They are throwaway test keys.
chmod 644 "$OUT/tls/server.key" "$OUT/tls/client.key"
chmod 600 "$OUT/tls/ca.key" "$OUT/tls/other-ca.key" "$OUT/ssh/id_ed25519" "$OUT/ssh/id_rsa" "$OUT/ssh/id_ed25519_encrypted"
hand_back

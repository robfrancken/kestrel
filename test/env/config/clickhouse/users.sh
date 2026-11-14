#!/bin/sh
# Makes the read-only user suite_ro1 (WP 5.5), for the driver's connect refusal test. The image's entrypoint runs it
# once, on a new container, while a server it started listens on 127.0.0.1. The password is the container's own
# CLICKHOUSE_PASSWORD, sent as a query parameter, so it is written into no file. No set -x: it would echo it.
set -eu

run() { # <client arguments>
  clickhouse client --host 127.0.0.1 --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" "$@"
}

if ! run --param_pw="$CLICKHOUSE_PASSWORD" --query \
  "CREATE USER IF NOT EXISTS suite_ro1 IDENTIFIED WITH sha256_password BY {pw:String} SETTINGS readonly = 1"; then
  # A server that refuses a parameter there gets a string literal instead, with its backslashes and quotes escaped,
  # on stdin.
  escaped=$(printf '%s' "$CLICKHOUSE_PASSWORD" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g")
  printf "CREATE USER IF NOT EXISTS suite_ro1 IDENTIFIED WITH sha256_password BY '%s' SETTINGS readonly = 1" \
    "$escaped" | run
fi

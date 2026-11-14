#!/bin/bash
# Restores {{name}} into {{database}} ({{engineName}}), while the app in {{app}} shows its maintenance page.
# The database is dumped as it is now into before-restore/ first, and loaded back if loading the dump fails.
set -Eeuo pipefail
umask 077
folder={{folder}}
dump="$folder/{{dumpPath}}"
if [ ! -f "$dump" ] || [ -L "$dump" ]; then
  echo 'The dump isn’t on the server any more' >&2
  exit 1
fi
{{#if mysql}}
cs=$({{client}} --no-defaults -NBe "SELECT CONCAT(DEFAULT_CHARACTER_SET_NAME, ' ', DEFAULT_COLLATION_NAME) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '{{database}}'")
if [[ ! $cs =~ ^[A-Za-z0-9_]+\ [A-Za-z0-9_]+$ ]]; then
  echo 'Could not read the database’s character set' >&2
  exit 1
fi
load() {
  {{client}} --no-defaults -e "DROP DATABASE IF EXISTS \`{{database}}\`; CREATE DATABASE \`{{database}}\` CHARACTER SET ${cs% *} COLLATE ${cs#* }" &&
    gunzip -c -- "$1" | {{client}} --no-defaults -- {{database}}
}
{{/if}}
{{#if postgresql}}
spec=$(runuser -u postgres -- psql -XAtq -F ' ' -d postgres -c "SELECT pg_get_userbyid(datdba), pg_encoding_to_char(encoding), datcollate, datctype FROM pg_database WHERE datname = '{{database}}'")
if [[ ! $spec =~ ^[a-z_][a-z0-9_]{0,62}\ [A-Za-z0-9_]+\ [A-Za-z0-9_.@-]+\ [A-Za-z0-9_.@-]+$ ]]; then
  echo 'Could not read the database’s owner and locale' >&2
  exit 1
fi
read -r owner encoding collate ctype <<<"$spec"
load() {
  runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -d postgres -c 'DROP DATABASE IF EXISTS "{{database}}" WITH (FORCE)' \
    -c "CREATE DATABASE \"{{database}}\" OWNER \"$owner\" ENCODING '$encoding' LC_COLLATE '$collate' LC_CTYPE '$ctype' TEMPLATE template0" &&
    gunzip -c -- "$1" | runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 --single-transaction -d {{database}} >/dev/null
}
{{/if}}
{{#if sqlite}}
db={{file}}
owner=$(stat -c %U -- "$db" 2>/dev/null || true)
if [ ! -f "$db" ] || [ -L "$db" ] || [[ ! $owner =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || [ "$owner" = root ]; then
  echo 'The database file isn’t an app’s own plain file' >&2
  exit 1
fi
# sqlite3's .restore writes into the file the app has open, as its owner, under SQLite's own locks. Root only pipes the
# dump to the owner's side, which writes it into a temporary folder of its own: root opens no file the owner can change.
load() {
  gunzip -c -- "$1" | runuser -u "$owner" -- bash -c \
    'd=$(mktemp -d) && cat >"$d/copy" && sqlite3 -init /dev/null -- "$1" ".restore $d/copy"; s=$?; rm -rf -- "$d"; exit $s' \
    _ "$db"
}
{{/if}}
if [ ! -f {{artisan}} ]; then
  echo 'The app has no artisan: its maintenance mode can’t be turned on' >&2
  exit 1
fi
artisan() { (cd -- {{app}} && runuser -u {{user}} -- env PATH={{binPath}} php artisan "$@") </dev/null; }
install -d -m 0700 -- "$folder/before-restore"
before="$folder/before-restore/{{database}}-$(date -u +%Y%m%d-%H%M%S).{{extension}}"
trap 'rm -f -- "$before.partial"; artisan up >/dev/null || echo "The app is still in maintenance mode: run php artisan up in it" >&2' EXIT
artisan down --retry=60
{{dump}} | gzip >"$before.partial"
mv -f -- "$before.partial" "$before"
if ! load "$dump"; then
  echo 'Loading the dump failed: loading the database as it was before the restore' >&2
  load "$before"
  exit 1
fi

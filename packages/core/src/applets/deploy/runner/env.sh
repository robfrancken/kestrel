# The `.env` key editor on the server (deploy Phase 2 plan §3.6; DEPLOY-17, DEPLOY-18): static text that env.ts puts
# after the values it sets, as shellQuote'd assignments (M the marker, F the .env file, A env-keys.awk, and each
# function's own), and before the one function it calls. Nothing here is interpolated by the core. The file's values
# never leave the server: env_keys and env_changed print names only, and env_write reads the new values from its stdin,
# never from its command line, and writes them only into the file. Runs with bash 3.2 too (macOS, in the tests).

# A line for the core, framed with the marker: "\x1e<marker>\x1f<kind>\x1f<text>".
env_say() { printf '\036%s\037%s\037%s\n' "$M" "$1" "$2"; }

# deploy.env.keys: each key's name and whether its value is empty, in file order (env-keys.awk). Exits 3 for a .env
# that isn't a file it can read.
env_keys() {
  if [ ! -e "$F" ] && [ ! -L "$F" ]; then
    env_say missing ''
    return 0
  fi
  [ -f "$F" ] && [ -r "$F" ] || exit 3
  env_say exists ''
  awk -v mode=keys -v marker="$M" -v env="$F" "$A" </dev/null
}

# Whether $1 holds the closing quote $2, as env-keys.awk finds it: in double quotes, \\ and \" don't close.
env_closes() {
  local s=$1
  if [ "$2" = '"' ]; then
    s=${s//\\\\/}
    s=${s//\\\"/}
  fi
  case "$s" in *"$2"*) return 0 ;; esac
  return 1
}

# Sets ENV_AT to the index of the key to set named $1; fails when it isn't one.
env_at() {
  local i=0
  while [ "$i" -lt "$N" ]; do
    if [ "${ENV_NAMES[$i]}" = "$1" ]; then
      ENV_AT=$i
      return 0
    fi
    i=$((i + 1))
  done
  return 1
}

env_removed() {
  local name
  for name in ${REMOVE[@]+"${REMOVE[@]}"}; do [ "$name" = "$1" ] && return 0; done
  return 1
}

# deploy.env.set: N records "<name>\0<value as the file holds it>\0" on stdin (env.ts quotes each value), and the
# names in REMOVE. The file is rewritten line by line: a key's first assignment becomes its new line (keeping its
# indent and `export`), its later ones and a removed key's go (with the lines their quoted values go on over), and new
# keys go at the end. Every other line stays as it was. It is written to a new file in the same folder and moved into
# place, so a deploy reading it never sees half of it. The new file keeps the old one's mode and group, and as root its
# owner too (review of #291: a `deploy:www-data 0640` file must stay readable by the app); a new one is 0600, and as
# root its folder's owner's. Exits 4 without the folder (D) when it may not create it (NEW=0: a script checkout), 3 for
# a .env that is a link or not a file, 5 when it can't keep the group (this user isn't in it), 2 for records that
# aren't the N it was told, 1 when a write fails; nothing is changed then.
env_write() {
  local name value line lead key rest quote='' keep=1 written=' ' i mode owner from
  local assignment='^([[:space:]]*(export[[:space:]]+)?)([A-Za-z_][A-Za-z0-9_.]*)[[:space:]]*=[[:space:]]*(.*)$'
  if [ ! -d "$D" ]; then
    [ "$NEW" = 1 ] || exit 4
    mkdir -p -- "$D" || exit 1
  fi
  umask 077
  if [ -L "$F" ] || { [ -e "$F" ] && [ ! -f "$F" ]; }; then exit 3; fi
  ENV_NAMES=()
  ENV_VALUES=()
  while IFS= read -r -d '' name && IFS= read -r -d '' value; do
    [[ $name =~ ^[A-Za-z_][A-Za-z0-9_]{0,127}$ ]] || exit 2
    ENV_NAMES+=("$name")
    ENV_VALUES+=("$value")
  done
  [ "${#ENV_NAMES[@]}" -eq "$N" ] || exit 2
  ENV_TEMP=$(mktemp "$D/.env.XXXXXXXXXX") || exit 1
  trap 'rm -f -- "$ENV_TEMP"' EXIT
  {
    if [ -f "$F" ]; then
      while IFS= read -r line || [ -n "$line" ]; do
        if [ -n "$quote" ]; then
          [ "$keep" = 0 ] || printf '%s\n' "$line"
          if env_closes "$line" "$quote"; then quote=''; fi
          continue
        fi
        if [[ $line =~ $assignment ]]; then
          lead=${BASH_REMATCH[1]}
          key=${BASH_REMATCH[3]}
          rest=${BASH_REMATCH[4]}
          case "$rest" in \"* | \'*) env_closes "${rest:1}" "${rest:0:1}" || quote=${rest:0:1} ;; esac
          if env_at "$key"; then
            keep=0
            case "$written" in
              *" $key "*) ;;
              *)
                printf '%s%s=%s\n' "$lead" "$key" "${ENV_VALUES[$ENV_AT]}"
                written="$written$key "
                ;;
            esac
            continue
          fi
          if env_removed "$key"; then
            keep=0
            continue
          fi
          keep=1
        fi
        printf '%s\n' "$line"
      done < "$F"
    fi
    i=0
    while [ "$i" -lt "$N" ]; do
      case "$written" in *" ${ENV_NAMES[$i]} "*) ;; *) printf '%s=%s\n' "${ENV_NAMES[$i]}" "${ENV_VALUES[$i]}" ;; esac
      i=$((i + 1))
    done
  } > "$ENV_TEMP" || exit 1
  # GNU stat, then BSD's.
  if [ -f "$F" ]; then from=$F; else from=$D; fi
  owner=$(stat -c %u:%g -- "$from" 2>/dev/null || stat -f %u:%g "$from") || exit 1
  if [ "$(id -u)" = 0 ]; then
    chown "$owner" "$ENV_TEMP" || exit 1
  elif [ -f "$F" ]; then
    chgrp "${owner#*:}" "$ENV_TEMP" || exit 5
  fi
  if [ -f "$F" ]; then
    mode=$(stat -c %a -- "$F" 2>/dev/null || stat -f %Lp "$F") && chmod "$mode" "$ENV_TEMP" || exit 1
  fi
  mv -f -- "$ENV_TEMP" "$F" || exit 1
}

# Each key's salted hash, as stage.sh's deploy_env_hash makes the snapshot's: "<name>\t<value>" lines from
# env-keys.awk in, "<name>\t<sha256(salt NUL value)>" out. env-keys.test.ts checks the two agree.
env_hash() { # <salt>
  local name value
  while IFS=$'\t' read -r name value; do
    printf '%s\t%s\n' "$name" "$(printf '%s\0%s' "$1" "$value" | sha256sum | cut -c 1-64)"
  done
}

# deploy.env.changedSince: the live file against the snapshot B made when a release went live (stage.sh), by the
# salted hashes, which stay here. Prints `missing` without a .env, `nobaseline` without a snapshot or salt, else
# `baseline` with the deploy that made the release (from its metadata R), then one `added`, `changed` or `removed` line
# per key that differs.
env_changed() {
  local salt
  if [ ! -f "$F" ] || [ ! -r "$F" ]; then
    env_say missing ''
    return 0
  fi
  if [ -z "$B" ] || [ ! -f "$B" ] || [ ! -s "$S" ]; then
    env_say nobaseline ''
    return 0
  fi
  salt=$(cat -- "$S") || exit 1
  env_say baseline "$(sed -n 's/.*"deployId":"\([^"]*\)".*/\1/p' "$R" 2>/dev/null | head -n 1)"
  awk -v mode=values -v env="$F" "$A" </dev/null 2>/dev/null | env_hash "$salt" |
    awk -v FS='\t' -v M="$M" -v B="$B" '
      FILENAME == B { base[$1] = $2; order[++n] = $1; next }
      {
        live[$1] = 1
        if (!($1 in base)) printf "\036%s\037added\037%s\n", M, $1
        else if (base[$1] != $2) printf "\036%s\037changed\037%s\n", M, $1
      }
      END { for (i = 1; i <= n; i++) if (!(order[i] in live)) printf "\036%s\037removed\037%s\n", M, order[i] }
    ' "$B" -
}

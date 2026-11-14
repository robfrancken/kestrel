# The monitor applet's reads (monitor applet design §4.4, WP 16.3; MON-3, MON-17), run on the Server as the SSH login
# with `bash -c`, after the core's shellQuote'd MON_* assignments: the only values in the script are those, each checked
# against a pattern first, and a random marker. They change nothing on the Server. Every line out is framed
# `\x1e<marker>\x1f<key>\x1f<field>…`, its control characters stripped and cut here, and checked again in the core.
# Commands that can hang run under `timeout`, everything runs under `nice` (and `ionice` where present), and nothing
# ever asks for a password: root's reads are `sudo -n -- <argv>`, each argv the core's own (its shapes checked there),
# except a log read's offset, a whole number this script works out, and a container's `--since`. A login with no sudo
# of its own but the monitor login's read helper (Phase 2, WP 16.14; MON_HELPER set) runs `sudo -n -- <helper>
# <subcommand>` instead, the helper's subcommand in place of each argv: the helper checks every argument again.
#
# A value read from the Server that goes back into a command (a unit from `list-units`, a path from nginx's files) is
# checked here against the same pattern the core uses, passed after `--`, and never as part of a word.

PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"
export LC_ALL=C
shopt -s nullglob
renice -n 10 -p $$ >/dev/null 2>&1 || true
if command -v ionice >/dev/null 2>&1; then ionice -c3 -p $$ >/dev/null 2>&1 || true; fi

US=$'\037'
say() { local IFS="$US"; printf '\036%s\037%s\n' "$MON_MARKER" "$*"; }
# One value: its first line, without control characters, cut.
one() { head -c "${1:-512}" | head -n 1 | tr -d '\000-\037\177'; }
# lines <key> <max bytes> <max lines>: each line of stdin as a framed line, tabs kept, at most <max lines> of them, and
# how many were left out after them.
# The key comes through the environment, not `-v`, which would turn a backslash in a file's name into a newline.
lines() {
  local key
  key=$(printf '%s' "$1" | tr -d '\000-\036\177')
  tr -d '\000-\010\013-\037\177' |
    MON_KEY=$key awk -v k="$MON_MARKER" -v max="$2" -v lim="$3" '
      BEGIN { key = ENVIRON["MON_KEY"] }
      NR <= lim { printf "\036%s\037%s\037%s\n", k, key, substr($0, 1, max) }
      END { if (NR > lim) printf "\036%s\037%s\037more\037%d\n", k, key, NR - lim }'
}
has() { command -v "$1" >/dev/null 2>&1; }
t() { if has timeout; then timeout "$MON_TIMEOUT" "$@"; else "$@"; fi; }
# Root's argv: as it is for a root login, through passwordless sudo for the others; nothing without either.
as_root() {
  if [ "$(id -u)" = 0 ]; then
    t "$@"
  elif [ "$MON_SUDO" = 1 ]; then
    t sudo -n -- "$@"
  else
    return 1
  fi
}
# root_read <argv…>: one of root's reads. With the read helper, the core passes the helper's subcommand and its
# arguments in place of the argv.
MON_HELPER=${MON_HELPER-}
root_read() { if [ -n "$MON_HELPER" ]; then t sudo -n -- "$MON_HELPER" "$@"; else as_root "$@"; fi; }
ID_RE='^[A-Za-z0-9:._/@+-]{1,256}$'

# The same patterns as the core's (remote/values.ts), and a pin's (the contract's MONITOR_UNIT_PATTERN).
PIN_RE='^[A-Za-z0-9:_.\\@][A-Za-z0-9:_.\\@-]{0,239}\.(service|timer|socket|target|mount|path)$'
UNIT_RE='^[A-Za-z0-9@:._\\][A-Za-z0-9@:._\\-]{0,199}\.(service|timer)$'
PATH_RE='^/[A-Za-z0-9._/@+-]{1,1023}$'
# A path the core may read: plain, no `..`, under the usual roots or one of the apps' deploy paths.
plain_path() {
  [[ $1 =~ $PATH_RE ]] || return 1
  case "/$1/" in */../* | */./*) return 1 ;; esac
  case "$1" in /var/log/* | /var/www/* | /srv/* | /home/*/* | /opt/*) return 0 ;; esac
  local p
  for p in ${MON_APP_PATH[@]+"${MON_APP_PATH[@]}"}; do
    case "$1" in "$p"/*) return 0 ;; esac
  done
  return 1
}

# ── Access ───────────────────────────────────────────────────────────────────────────────────────────────────────────

mon_access() {
  say login "$(id -un 2>/dev/null | one)"
  say groups "$(id -nG 2>/dev/null | one)"
  local c
  for c in journalctl docker supervisorctl needrestart dnf apt-get canonical-livepatch; do
    if has "$c"; then say tool "$c"; fi
  done
  if has dnf; then say dnf.version "$(t dnf --version 2>/dev/null </dev/null | one)"; fi
  # needrestart's version: one too old to run safely (CVE-2024-48990) isn't run (remote/needrestart.ts).
  if has needrestart; then
    say needrestart.version "$(dpkg-query -W -f '${Version}' needrestart 2>/dev/null </dev/null | one)"
  fi
  say_hardlinks
  # The monitor login's read helper, when sudo lets this login run it without a password (`sudo -n -l <command>` says
  # so, prompting for nothing), and the root-only logs its sources file (root's, 0644) lists.
  if [ -n "${MON_HELPER_AT-}" ] && [ -x "$MON_HELPER_AT" ] && has sudo &&
    t sudo -n -l -- "$MON_HELPER_AT" </dev/null >/dev/null 2>&1; then
    say helper 1
    if [ -r "$MON_HELPER_SOURCES" ]; then head -c 65536 -- "$MON_HELPER_SOURCES" | lines hsrc 2048 128; fi
  fi
}

# ── Health ───────────────────────────────────────────────────────────────────────────────────────────────────────────

mon_health() {
  head -n 1 /proc/stat 2>/dev/null | lines cpu 1024 1
  lines load 256 1 </proc/loadavg
  say cores "$(nproc 2>/dev/null | one)"
  grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo 2>/dev/null | lines mem 256 8
  t df -PkT -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null </dev/null | lines df 1024 64
  t df -PkTi -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null </dev/null | lines dfi 1024 64
  lines net 1024 64 </proc/net/dev
  lines io 512 512 </proc/diskstats
  local p
  for p in cpu memory io; do
    if [ -r "/proc/pressure/$p" ]; then lines "psi.$p" 256 2 <"/proc/pressure/$p"; fi
  done
  say uptime "$(cut -d' ' -f1 /proc/uptime 2>/dev/null | one)"
  say date "$(date +%s%z | one)"
  ps -eo comm=,pcpu=,pmem=,rss= --sort=-pcpu 2>/dev/null | head -n 6 | lines ps 256 6
  say kernel "$(uname -r | one)"
  say virt "$(t systemd-detect-virt 2>/dev/null </dev/null | one 64)"
  say ntp "$(t timedatectl show -p NTPSynchronized --value 2>/dev/null </dev/null | one 16)"
}

# ── Services ─────────────────────────────────────────────────────────────────────────────────────────────────────────

# The units, and those to look at closer: the user's pins first, then the known and failed ones, 64 at most; without
# systemd's list (a container's shim), the known services and the pins one by one.
WATCHED=()
list_units() {
  local out u load active sub _
  for u in ${MON_PINNED[@]+"${MON_PINNED[@]}"}; do
    [[ $u =~ $PIN_RE ]] || continue
    case " ${WATCHED[*]} " in *" $u "*) ;; *) [ "${#WATCHED[@]}" -lt 64 ] && WATCHED+=("$u") ;; esac
  done
  if out=$(t systemctl list-units --type=service,timer --all --plain --no-legend --no-pager 2>/dev/null </dev/null) &&
    [ -n "$out" ]; then
    printf '%s\n' "$out" | lines unit 512 1000
    while read -r u load active sub _; do
      [[ $u =~ $UNIT_RE ]] || continue
      [ "${#WATCHED[@]}" -lt 64 ] || break
      case " ${WATCHED[*]} " in *" $u "*) continue ;; esac
      if [[ $u =~ $MON_KNOWN ]] || [ "$active" = failed ]; then WATCHED+=("$u"); fi
    done <<<"$out"
  else
    say units none
    for u in ${MON_KNOWN_UNITS[@]+"${MON_KNOWN_UNITS[@]}"} ${WATCHED[@]+"${WATCHED[@]}"}; do
      say active "$u" "$(t systemctl is-active -- "$u" 2>/dev/null </dev/null | one 64)"
    done
  fi
}

mon_services() {
  list_units
  if [ "${#WATCHED[@]}" -gt 0 ]; then
    t systemctl show -p Id,ActiveState,SubState,Result,NRestarts,ActiveEnterTimestamp,MemoryCurrent \
      -- "${WATCHED[@]}" 2>/dev/null </dev/null | lines show 512 1024
  fi
  t systemctl list-timers --all --plain --no-legend --no-pager 2>/dev/null </dev/null | lines timer 512 300
  if [ "${#MON_SUPERVISOR[@]}" -gt 0 ]; then
    root_read "${MON_SUPERVISOR[@]}" 2>&1 </dev/null | lines sup 512 300
  fi
  if [ "${#MON_DOCKER[@]}" -gt 0 ]; then
    root_read "${MON_DOCKER[@]}" 2>/dev/null </dev/null | lines docker 1024 200
  fi
}

# ── Logs ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

# The journal of the watched units after the cursor, or the last ten minutes when there is none or the units changed;
# then the kernel's warnings.
# The journal of the core's journal sources' units (MON_JOURNAL, checked there) after the cursor the core kept with that
# same set of units, else the last ten minutes; then the kernel's warnings after their own cursor.
mon_journal() {
  has journalctl || return 0
  local fields=--output-fields=MESSAGE,PRIORITY,_SYSTEMD_UNIT,SYSLOG_IDENTIFIER,_PID
  if [ "${#MON_JOURNAL[@]}" -gt 0 ]; then
    local args=(--no-pager -o json "$fields" -n 5000) u
    if [ -n "$MON_JCURSOR" ]; then args+=("--after-cursor=$MON_JCURSOR"); else args+=(--since=-10min); fi
    for u in "${MON_JOURNAL[@]}"; do args+=(-u "$u"); done
    t journalctl "${args[@]}" 2>/dev/null </dev/null | lines j 65536 5000
    say jstatus "${PIPESTATUS[0]}"
  fi
  if [ "$MON_KERNEL" = 1 ]; then
    local kargs=(--no-pager -o json "$fields" -k -p warning -n 500)
    if [ -n "$MON_KCURSOR" ]; then kargs+=("--after-cursor=$MON_KCURSOR"); else kargs+=(--since=-10min); fi
    t journalctl "${kargs[@]}" 2>/dev/null </dev/null | lines k 65536 500
    say kstatus "${PIPESTATUS[0]}"
  fi
}

# A window's whole lines: everything up to its last newline, and a last line over MON_CUT bytes, cut, though it has
# none. The bytes it consumed go to stderr as `!<n>!`, a mark base64 never makes. With `drop`, the window starts inside
# a line (a first read's backfill, a skip): that piece is consumed but never sent, as the .env mask matches only whole
# values (security review; the shared reader's LOGS_SKIP does the same).
MON_WINDOW='NR > 1 { if (!(drop && NR == 2)) print prev; used += length(prev) + 1 }
{ prev = $0 }
END {
  if (prev != "" && length(prev) >= cut && !(drop && NR == 1)) { print prev; used += length(prev) }
  printf "!%d!", used > "/dev/stderr"
}'

mask() {
  if [ -n "$1" ] && [ -f "$1" ] && [ -r "$1" ]; then awk -v env="$1" "$MON_MASK_PROGRAM"; else cat; fi
}

# read_from <root> <path> <byte> <id> <inode> <bytes>: at most <bytes> of the file from <byte> (1-based), as the login,
# as root, or through the read helper by the source's id and the file's inode (it finds the file, or its .1).
read_from() {
  if [ "$1" != 1 ]; then
    tail -c "+$3" -- "$2" 2>/dev/null | head -c "$6"
  elif [ -n "$MON_HELPER" ]; then
    root_read log "$4" "$5" $(($3 - 1)) "$6" 2>/dev/null </dev/null
  else
    as_root tail -c "+$3" -- "$2" 2>/dev/null </dev/null | head -c "$6"
  fi
}

LEFT=0
# window <id> <path> <inode> <start> <size> <max> <env> <root> [drop]: the bytes from <start>, at most <max> and what is
# left of the budget, cut to whole lines (the first dropped with `drop`: it starts inside a line), masked with the
# app's .env, as base64.
window() {
  local n=$(($5 - $4)) out used b64
  [ "$n" -le "$6" ] || n=$6
  [ "$n" -le "$LEFT" ] || n=$LEFT
  if [ "$n" -le 0 ]; then
    say chunk "$1" "$3" "$4" 0 ""
    return 0
  fi
  out=$({ read_from "$8" "$2" $(($4 + 1)) "$1" "$3" "$n" | { cat; echo; } |
    awk -v cut="$MON_CUT" -v drop="${9:-0}" "$MON_WINDOW" 2>&3 | mask "$7" | base64 -w0; } 3>&1)
  case "$out" in
    *!*!*)
      used=${out#*!}
      used=${used%%!*}
      b64=${out%%!*}${out#*!*!}
      ;;
    *)
      used=0
      b64=$out
      ;;
  esac
  [[ $used =~ ^[0-9]{1,15}$ ]] || used=0
  LEFT=$((LEFT - used))
  say chunk "$1" "$3" "$4" "$used" "$b64"
}

# The shared safe-read check (servers/logs): who may write each folder down to each of MON_CHECK's files, their type
# and links, and whether the kernel protects hard links. ROOT_OK when root's reads can run. Through the read helper,
# MON_CHECK is its `stat` of the sources' ids, which runs the same check as root: each line says the file's (0) or
# its .1's (1) inode and size, or why not (missing, refused, unlisted); ROOT_STAT takes the inodes and sizes by path.
ROOT_OK=0
declare -A ROOT_STAT HPATH
root_check() {
  local name id which inode size
  if [ -n "$MON_HELPER" ]; then
    ROOT_OK=1
    say root 1
    say via helper
    [ "${#MON_CHECK[@]}" -gt 0 ] || return 0
    while IFS=$'\t' read -r id which inode size; do
      [[ $id =~ $ID_RE ]] || continue
      say hstat "$id" "$which" "$inode" "$size"
      [[ $which =~ ^[01]$ && $inode =~ ^[0-9]{1,20}$ && $size =~ ^[0-9]{1,15}$ ]] || continue
      name=${HPATH[$id]-}
      [ -n "$name" ] || continue
      [ "$which" = 0 ] || name=$name.1
      ROOT_STAT[$name]="$inode $size"
    done < <(root_read "${MON_CHECK[@]}" 2>/dev/null </dev/null | head -c 65536)
    return 0
  fi
  if as_root true; then
    ROOT_OK=1
    say root 1
    if [ "${#MON_CHECK[@]}" -gt 0 ]; then
      say_stats as_root "${MON_CHECK[@]}"
    fi
  else
    say root 0
  fi
}

# The check alone, for discovery's root sources (whether this login has passwordless root is found here), and
# Docker's containers when root can list them.
# A login with sudo of its own (or root) reads as root directly; else the read helper, when the core passed it, takes
# its `stat` of the listed sources (MON_HCHECK) and its `docker-ps`.
mon_check() {
  if [ "$(id -u)" = 0 ] || { has sudo && t sudo -n true </dev/null >/dev/null 2>&1; }; then
    MON_SUDO=1
    MON_HELPER=
  fi
  if [ -n "$MON_HELPER" ]; then
    MON_CHECK=(${MON_HCHECK[@]+"${MON_HCHECK[@]}"})
    MON_DOCKER=(docker-ps)
  fi
  root_check
  if [ "$ROOT_OK" = 1 ] && [ "${#MON_DOCKER[@]}" -gt 0 ] && has docker; then
    root_read "${MON_DOCKER[@]}" 2>/dev/null </dev/null | lines docker 1024 200
  fi
}

mon_files() {
  LEFT=$MON_BUDGET
  local ino size name i
  for i in "${!MON_F_ID[@]}"; do HPATH[${MON_F_ID[$i]}]=${MON_F_PATH[$i]}; done
  if [ "${#MON_CHECK[@]}" -gt 0 ]; then root_check; fi
  if [ "$ROOT_OK" = 1 ] && [ -z "$MON_HELPER" ] && [ "${#MON_INODES[@]}" -gt 0 ]; then
    while read -r ino size name; do
      [[ $ino =~ ^[0-9]{1,20}$ && $size =~ ^[0-9]{1,15}$ ]] && ROOT_STAT[$name]="$ino $size"
    done < <(as_root "${MON_INODES[@]}" 2>/dev/null </dev/null | head -c 65536)
  fi
  for i in "${!MON_F_ID[@]}"; do source_file "$i"; done
}

# stat_of <root> <path>: "<inode> <size>", or nothing when it isn't there.
stat_of() {
  if [ "$1" = 1 ]; then printf '%s' "${ROOT_STAT[$2]-}"; else stat -L -c '%i %s' -- "$2" 2>/dev/null | one 64; fi
}

# source_file <index>: one file source, from its offset, through a rotation or a truncation, within the budget.
source_file() {
  local id=${MON_F_ID[$1]} path=${MON_F_PATH[$1]} root=${MON_F_ROOT[$1]} off=${MON_F_OFF[$1]} ino=${MON_F_INO[$1]}
  local max=${MON_F_MAX[$1]} env=${MON_F_ENV[$1]} st st1 cur size behind drop=0
  if [ "$root" = 1 ] && [ "$ROOT_OK" != 1 ]; then return 0; fi
  st=$(stat_of "$root" "$path")
  if [ -z "$st" ]; then
    say gone "$id"
    return 0
  fi
  cur=${st% *}
  size=${st#* }
  say fstat "$id" "$cur" "$size"
  if [ "${MON_F_NEW[$1]}" = 1 ]; then
    # A first read is a backfill of the file's last MON_JUMP bytes, from inside a line when it starts past 0.
    off=$((size > MON_JUMP ? size - MON_JUMP : 0))
    [ "$off" -eq 0 ] || drop=1
  elif [ -n "$ino" ] && [ "$ino" != "$cur" ]; then
    # Rotated: the rest of <path>.1 first when it is the file read so far, then the new file from its start.
    st1=$(stat_of "$root" "$path.1")
    if [ -n "$st1" ] && [ "${st1% *}" = "$ino" ]; then
      window "$id" "$path.1" "$ino" "$off" "${st1#* }" "$max" "$env" "$root"
    else
      say gap "$id" rotated
    fi
    off=0
  elif [ "$size" -lt "$off" ]; then
    say gap "$id" truncated
    off=0
  fi
  behind=$((size - off))
  if [ "$behind" -gt "$MON_BEHIND" ]; then
    say skip "$id" $((behind - MON_JUMP))
    off=$((size - MON_JUMP))
    drop=1
  fi
  window "$id" "$path" "$cur" "$off" "$size" "$max" "$env" "$root" "$drop"
}

mon_docker_logs() {
  local i
  for i in "${!MON_D_ID[@]}"; do
    if [ -n "$MON_HELPER" ]; then
      root_read docker-logs "${MON_D_NAME[$i]}" "${MON_D_SINCE[$i]}" 2000 2>&1 </dev/null
    else
      as_root docker logs --timestamps --since "${MON_D_SINCE[$i]}" --tail 2000 -- "${MON_D_NAME[$i]}" 2>&1 </dev/null
    fi | lines "dline$US${MON_D_ID[$i]}" 65536 2000
  done
}

# Site checks (server observability, WP 16.22): each site nginx serves, asked on the Server itself (curl's --resolve
# to 127.0.0.1, so no DNS and nothing leaves the Server), all at once while the rest of the cycle reads, each within
# 10 s, without following a redirect: `site <index> <status> <seconds>`, 000 when nothing answered. The names, paths
# and ports are the core's, each checked against its pattern again here, and passed as single words after `--`.
SITE_NAME_RE='^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$'
SITE_PATH_RE='^/[A-Za-z0-9._~/-]{0,255}$'
MON_SITE_DIR=''
MON_SITE_PIDS=()
mon_sites_start() {
  [ "${#MON_SITE_NAME[@]}" -gt 0 ] && has curl || return 0
  MON_SITE_DIR=$(mktemp -d 2>/dev/null) || return 0
  local i n p port scheme
  for i in "${!MON_SITE_NAME[@]}"; do
    n=${MON_SITE_NAME[$i]}
    p=${MON_SITE_PATH[$i]-}
    port=${MON_SITE_PORT[$i]-}
    [[ $n =~ $SITE_NAME_RE && $p =~ $SITE_PATH_RE && $port =~ ^[0-9]{1,5}$ ]] || continue
    case "$p/" in */../* | */./*) continue ;; esac
    scheme=http
    if [ "${MON_SITE_TLS[$i]-}" = 1 ]; then scheme=https; fi
    curl -s -o /dev/null -w '%{http_code} %{time_total}' --max-time 10 --proto =http,https --max-redirs 0 \
      --resolve "$n:$port:127.0.0.1" -- "$scheme://$n:$port$p" >"$MON_SITE_DIR/$i" 2>/dev/null </dev/null &
    MON_SITE_PIDS+=("$!")
  done
}
mon_sites_end() {
  [ -n "$MON_SITE_DIR" ] || return 0
  if [ "${#MON_SITE_PIDS[@]}" -gt 0 ]; then wait "${MON_SITE_PIDS[@]}" 2>/dev/null; fi
  local f answer
  for f in "$MON_SITE_DIR"/*; do
    answer=$(head -c 64 -- "$f" | tr -cd '0-9. ')
    say site "${f##*/}" ${answer}
  done
  # Its answers, then the folder, one by one: a read never removes recursively.
  rm -f -- "$MON_SITE_DIR"/* 2>/dev/null
  rmdir -- "$MON_SITE_DIR" 2>/dev/null
}

mon_cycle() {
  mon_sites_start
  mon_health
  mon_services
  mon_journal
  mon_files
  mon_docker_logs
  mon_sites_end
}

# ── Updates and the kernel ───────────────────────────────────────────────────────────────────────────────────────────

mon_apt() {
  t apt-get -s -o Debug::NoLocking=1 -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= dist-upgrade \
    2>&1 </dev/null | lines apt 1024 6000
  say apt.status "${PIPESTATUS[0]}"
  t apt-mark showhold 2>/dev/null </dev/null | lines hold 256 500
  local f
  for f in /var/lib/apt/periodic/update-success-stamp /var/lib/apt/lists; do
    say mtime "$f" "$(stat -c %Y -- "$f" 2>/dev/null | one 32)"
  done
  t dpkg-query -W -f '${Package}\t${Version}\t${db:Status-Abbrev}\n' 'linux-image-*' 2>/dev/null </dev/null |
    lines kpkg 256 200
  say kernel "$(uname -r | one)"
  if [ -e /var/run/reboot-required ]; then say reboot 1; fi
  if [ -r /var/run/reboot-required.pkgs ]; then head -n 64 /var/run/reboot-required.pkgs | lines rpkg 256 64; fi
  if [ "${MON_NR:-0}" = 1 ] && has needrestart; then
    if [ "${#MON_NEEDRESTART[@]}" -gt 0 ]; then
      root_read "${MON_NEEDRESTART[@]}" 2>/dev/null </dev/null | lines nr 512 300
    else
      t needrestart -b 2>/dev/null </dev/null | lines nr 512 300
    fi
  fi
  say uu "$(dpkg-query -W -f '${Status}' unattended-upgrades 2>/dev/null </dev/null | one)"
  t apt-config dump 2>/dev/null </dev/null | grep '^APT::Periodic::' | lines periodic 256 50
  f=/var/log/unattended-upgrades/unattended-upgrades.log
  if [ -r "$f" ]; then tail -n 200 -- "$f" | lines uulog 1024 200; fi
  if [ "${#MON_LIVEPATCH[@]}" -gt 0 ] && has canonical-livepatch; then
    root_read "${MON_LIVEPATCH[@]}" 2>/dev/null </dev/null | lines lp 65536 400
  fi
}

mon_dnf() {
  t dnf -C -q check-update 2>/dev/null </dev/null | lines dnf 1024 6000
  say dnf.status "${PIPESTATUS[0]}"
  # dnf 5 (RHEL 10, Fedora) moved updateinfo to `advisory`; its --version starts `dnf5` or `5.`.
  local version
  version=$(t dnf --version 2>/dev/null </dev/null | one 64)
  say dnf.version "$version"
  if [[ $version =~ ^(dnf5|5\.) ]]; then
    t dnf -C -q advisory list --security --updates 2>/dev/null </dev/null | lines sec 512 6000
  else
    t dnf -C -q updateinfo list --security --available 2>/dev/null </dev/null | lines sec 512 6000
  fi
  say mtime /var/cache/dnf "$(stat -c %Y -- /var/cache/dnf 2>/dev/null | one 32)"
  t rpm -q kernel-core --qf '%{VERSION}-%{RELEASE}.%{ARCH}\n' 2>/dev/null </dev/null | lines kpkg 256 50
  say kernel "$(uname -r | one)"
  t dnf needs-restarting -r 2>/dev/null </dev/null | lines nrr 512 50
  say nrr.status "${PIPESTATUS[0]}"
  t dnf needs-restarting -s 2>/dev/null </dev/null | lines nrs 256 300
  local u
  for u in dnf-automatic.timer dnf-automatic-install.timer; do
    say auto "$u" "$(t systemctl is-enabled -- "$u" 2>/dev/null </dev/null | one 64)"
  done
}

mon_updates() {
  say date "$(date +%s%z | one)"
  if [ "$MON_FAMILY" = dnf ]; then mon_dnf; else mon_apt; fi
}

# ── Discovery ────────────────────────────────────────────────────────────────────────────────────────────────────────

# log_file <path>: whether it is there and the login can read it, for a path that passes the pattern.
log_file() {
  plain_path "$1" || return 0
  local e=0 r=0
  if [ -e "$1" ]; then e=1; fi
  if [ -r "$1" ]; then r=1; fi
  say logf "$1" "$e" "$r"
}

# app <path> <live> <env>: the app's owner, its live release's link, its newest Laravel log and whether its .env reads.
app() {
  local f n=''
  say app "$1" "$(stat -c %U -- "$1" 2>/dev/null | one 64)" "$(readlink -- "$1/current" 2>/dev/null | one 1024)"
  for f in "$2"/storage/logs/laravel.log "$2"/storage/logs/laravel-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].log; do
    [ -f "$f" ] || continue
    if [ -z "$n" ] || [ "$f" -nt "$n" ]; then n=$f; fi
  done
  if [ -n "$n" ]; then log_file "$n"; fi
  if [ -n "$3" ]; then
    local r=0
    if [ -r "$3" ]; then r=1; fi
    say env "$1" "$r"
  fi
}

# fpm_log <php-fpm.conf>: its error_log line, and that log (a relative one is under /var/log, as PHP-FPM reads it).
fpm_log() {
  local p
  p=$(grep -E '^[[:space:]]*error_log[[:space:]]*=' -- "$1" 2>/dev/null | head -n 1 |
    sed 's/^[^=]*=[[:space:]]*//; s/[[:space:]]*$//' | one 1024)
  [ -n "$p" ] || return 0
  case "$p" in /*) ;; *) p=/var/log/$p ;; esac
  say fpmlog "$p"
  log_file "$p"
}

mon_discover() {
  mon_access
  list_units
  local f n=0 v d p root
  for f in /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf; do
    [ "$n" -lt 64 ] || break
    [ -f "$f" ] && [ -r "$f" ] || continue
    n=$((n + 1))
    head -c 262144 -- "$f" | lines "ngx$US$f" 2048 4000
    while read -r p; do log_file "$p"; done < <(head -c 262144 -- "$f" |
      awk '($1 == "access_log" || $1 == "error_log") && $2 != "off" { sub(/;$/, "", $2); print $2 }')
    while read -r root; do
      plain_path "$root" || continue
      case "$root" in */public) ;; *) continue ;; esac
      d=${root%/public}
      if [ -f "$d/artisan" ]; then app "$d" "$d" "$d/.env"; fi
    done < <(head -c 262144 -- "$f" | awk '$1 == "root" { sub(/;$/, "", $2); print $2 }' | sort -u)
  done
  for d in /etc/php/*/fpm; do
    v=${d%/fpm}
    v=${v##*/}
    [[ $v =~ ^[0-9]{1,2}\.[0-9]{1,2}$ ]] || continue
    say fpm "$v"
    fpm_log "$d/php-fpm.conf"
  done
  if [ -r /etc/php-fpm.conf ]; then
    say fpm rhel
    fpm_log /etc/php-fpm.conf
  fi
  for f in /var/log/mysql/error.log /var/log/mariadb/mariadb.log /var/log/redis/redis-server.log \
    /var/log/redis/redis.log /var/log/auth.log /var/log/secure \
    /var/log/unattended-upgrades/unattended-upgrades.log; do
    log_file "$f"
  done
  n=0
  for f in /var/log/postgresql/*.log; do
    [ "$n" -lt 8 ] || break
    n=$((n + 1))
    log_file "$f"
  done
  n=0
  for f in /etc/supervisor/conf.d/*.conf /etc/supervisord.d/*.ini; do
    [ "$n" -lt 64 ] || break
    [ -f "$f" ] && [ -r "$f" ] || continue
    n=$((n + 1))
    grep -E '^[[:space:]]*(\[program:|stdout_logfile|stderr_logfile)' -- "$f" 2>/dev/null | lines "supconf$US$f" 1024 256
    while read -r p; do log_file "$p"; done < <(grep -E '^[[:space:]]*std(out|err)_logfile[[:space:]]*=' -- "$f" 2>/dev/null |
      sed 's/^[^=]*=[[:space:]]*//; s/[[:space:]]*$//' | head -n 64)
  done
  local i
  for i in "${!MON_APP_PATH[@]}"; do app "${MON_APP_PATH[$i]}" "${MON_APP_LIVE[$i]}" "${MON_APP_ENV[$i]}"; done
}

# ── Inventory (Phase 2, WP 16.10) ────────────────────────────────────────────────────────────────────────────────────
# The OS's packages as the login reads them, and the lockfiles at the top of each app's live release: what is there,
# its size, and whether the login can read it as a regular file, never through a link. Each file is then read on its
# own (mon_lockfile), whole up to the cap. `.env`, `.npmrc` and `auth.json` are never named.

REQ_RE='^requirements[A-Za-z0-9._-]{0,64}\.txt$'

# root_safe <file>: whether a root login may read the file. As root, a link anyone else planted in its folders would
# be followed (security review of #834), so only a file no one but root can have put there is read: every folder from
# / down to it root's and written by root alone, the file a regular one with one link, and the kernel protecting hard
# links (the shared safe-read check's rule, servers/logs, for a file outside /var/log). Any other login reads as itself.
root_safe() {
  [ "$(id -u)" = 0 ] || return 0
  [ "$(head -c 4 /proc/sys/fs/protected_hardlinks 2>/dev/null | tr -cd 0-9)" = 1 ] || return 1
  local d=${1%/*} s
  while :; do
    s=$(stat -c '%U %a %F' -- "${d:-/}" 2>/dev/null) || return 1
    [[ $s =~ ^root\ ([0-7]{3,4})\ directory$ ]] || return 1
    (( (8#${BASH_REMATCH[1]} & 8#022) == 0 )) || return 1
    [ -n "$d" ] || break
    d=${d%/*}
  done
  s=$(stat -c '%h %F' -- "$1" 2>/dev/null) || return 1
  [[ $s =~ ^1\ regular(\ empty)?\ file$ ]]
}

# lock_state <app index> <folder> <file>: `lock <index> <file> <state> <size>`, or nothing when it isn't there.
lock_state() {
  local p="$2/$3"
  [ -e "$p" ] || [ -L "$p" ] || return 0
  if [ -L "$p" ] || [ ! -f "$p" ] || [ ! -r "$p" ] || ! root_safe "$p"; then
    say lock "$1" "$3" unreadable 0
    return 0
  fi
  say lock "$1" "$3" ok "$(stat -c %s -- "$p" 2>/dev/null | one 32)"
}

# The installed version's sources in `apt-cache policy <packages>`: each package's name, its `***` line and the
# sources under it, nothing else, so thousands of packages stay small.
MON_POLICY_AWK='/^[^ \t].*:$/ { print; inst = 0; next }
/^ \*\*\* / { print; inst = 1; next }
/^     [^ ]/ { inst = 0; next }
inst && /^      +-?[0-9]+ / { print }'

mon_inventory() {
  case "$MON_PKG" in
    dpkg)
      local out code b st names=()
      local -A seen=()
      out=$(t dpkg-query -W -f '${binary:Package}\t${Version}\t${source:Package}\t${source:Version}\t${db:Status-Abbrev}\n' \
        2>/dev/null </dev/null)
      code=$?
      printf '%s\n' "$out" | lines pkg 1024 50000
      say pkg.exit "$code"
      # Where each installed version came from: the core sends only the official archives' packages (§4.15).
      while IFS=$'\t' read -r b _ _ _ st; do
        b=${b%%:*}
        if [[ $st == ii* && $b =~ ^[a-z0-9][a-z0-9.+-]{0,99}$ && -z ${seen[$b]-} ]]; then
          seen[$b]=1
          names+=("$b")
        fi
      done <<<"$out"
      if [ "${#names[@]}" -gt 0 ] && has apt-cache; then
        t apt-cache policy 2>/dev/null </dev/null | head -n 20000 | awk "$MON_REL_AWK" | lines rel 1100 5000
        t apt-cache policy "${names[@]}" 2>/dev/null </dev/null | awk "$MON_POLICY_AWK" | lines pol 600 200000
      fi
      ;;
    rpm)
      t rpm -qa --qf '%{NAME}\t%{EPOCHNUM}:%{VERSION}-%{RELEASE}\t%{SOURCERPM}\t%{VENDOR}\n' 2>/dev/null </dev/null |
        lines pkg 1024 50000
      say pkg.exit "${PIPESTATUS[0]}"
      # RHEL's product, which its OSV ecosystem names (the core checks it against a CPE's shape).
      say os.cpe "$(sed -n 's/^CPE_NAME=//p' /etc/os-release 2>/dev/null | head -n 1 | tr -d "\"'" | one 256)"
      ;;
  esac
  local i d f n
  for i in "${!MON_INV_DIR[@]}"; do
    d=${MON_INV_DIR[$i]}
    for f in "${MON_LOCKFILES[@]}"; do lock_state "$i" "$d" "$f"; done
    n=0
    for f in "$d"/requirements*.txt; do
      f=${f##*/}
      [[ $f =~ $REQ_RE ]] || continue
      [ "$n" -lt "$MON_REQ_MAX" ] || break
      n=$((n + 1))
      lock_state "$i" "$d" "$f"
    done
  done
}

# One lockfile, at most MON_MAX bytes and one more (so a file that grew past the cap shows), streamed as base64.
mon_lockfile() {
  plain_path "$MON_FILE" || return 0
  if [ -L "$MON_FILE" ] || [ ! -f "$MON_FILE" ] || [ ! -r "$MON_FILE" ] || ! root_safe "$MON_FILE"; then
    say lockdata unreadable
    return 0
  fi
  printf '\036%s\037lockdata\037ok\037' "$MON_MARKER"
  head -c $((MON_MAX + 1)) -- "$MON_FILE" 2>/dev/null </dev/null | base64 -w0
  printf '\n'
}

# The monitor watcher (Phase 3, WP 16.20; monitor applet design §4.10): whether its login and the Server's sendmail are
# there, and whether that sendmail needs privileges the watcher runs without (NoNewPrivileges): setuid or setgid itself
# (Exim's, Sendmail's), or Postfix's, which hands mail to the setgid postdrop; each of its managed files as `absent`, `foreign` (no header, or not a plain file) or its header's hash and
# its body's, which the core compares for drift; its config; when it last ran; what it fired and sent; and its samples
# newer than MON_W_SINCE (epoch seconds), at most 4 MiB. The files are 0644 and the state the watcher's own: a root
# login reads the state as the monitor login (runuser), so a link the watcher's user planted there is never followed
# as root.
MANAGED_RE='^# [A-Za-z0-9_-]{1,64}-managed v1 sha256:([0-9a-f]{64})'
as_watcher() { if [ "$(id -u)" = 0 ]; then t runuser -u "$MON_W_USER" -- "$@"; else t "$@"; fi; }
mon_watcher() {
  if getent passwd -- "$MON_W_USER" >/dev/null 2>&1; then say w.user 1; fi
  local f h line mta
  if [ -x "$MON_W_SENDMAIL" ]; then
    say w.sendmail 1
    mta=$(readlink -f -- "$MON_W_SENDMAIL" 2>/dev/null)
    if [ -u "$mta" ] || [ -g "$mta" ] || [ -g "$MON_W_POSTDROP" ]; then say w.sendmail.privileged 1; fi
  fi
  for f in "${MON_W_FILES[@]}"; do
    if [ ! -e "$f" ] && [ ! -L "$f" ]; then
      say w.file "$f" absent
      continue
    fi
    h=1
    line=$(head -n 1 -- "$f" 2>/dev/null | one 4096)
    if [[ $line == '#!'* ]]; then
      h=2
      line=$(sed -n 2p -- "$f" 2>/dev/null | one 4096)
    fi
    if [ ! -L "$f" ] && [ -f "$f" ] && [[ $line =~ $MANAGED_RE ]]; then
      say w.file "$f" "${BASH_REMATCH[1]}" "$(sed "${h}d" -- "$f" | sha256sum | cut -c 1-64)"
    else
      say w.file "$f" foreign
    fi
  done
  if [ -f "$MON_W_CONF" ] && [ ! -L "$MON_W_CONF" ]; then head -c 65536 -- "$MON_W_CONF" | lines wconf 4096 400; fi
  [ -d "$MON_W_STATE" ] && [ ! -L "$MON_W_STATE" ] || return 0
  say w.last "$(as_watcher head -c 16 -- "$MON_W_STATE/last-run" 2>/dev/null | tr -cd 0-9)"
  as_watcher head -c 262144 -- "$MON_W_STATE/alerts.tsv" 2>/dev/null | lines walert 1024 500
  as_watcher awk -F'\t' -v since="$MON_W_SINCE" '$1 > since' "$MON_W_STATE/samples.tsv" 2>/dev/null |
    head -c 4194304 | lines wsample 600 60000
}

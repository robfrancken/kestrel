# The monitor read helper (monitor applet design §4.2 and §4.8, MON-29; D25): the one program the <exe>-monitor login
# may run as root, through the one line of /etc/sudoers.d/<exe>-monitor, which names it without arguments. So every
# argument is checked here against its pattern before anything runs; nothing is eval'd or run through a shell; bash
# runs with -p (no BASH_ENV, no functions from the environment), PATH and IFS are fixed, every command runs under
# timeout and its output is capped. It reads, and changes nothing. The MONITOR_READ_* values above are the core's,
# written with this file (servers/monitor-read.ts).
#
# A log is read only by an id the sources file lists (root's, 0644; changing it is a reviewed change set), through the
# same safe-read check as the monitor applet's own root reads (servers/logs): a regular file with one link, in
# folders from /var/log down that only root (or Ubuntu's syslog group) can write, with the kernel's protected_hardlinks
# on. A rotated file is `<path>.1`, under the same check.
#
# Each subcommand takes exactly its arguments:
#   sshd | ports | supervisor | docker-ps | needrestart | livepatch   what root's argv for each prints
#   admins                                    <user> TAB yes|no|'' for each admin group member: NOPASSWD in sudo -l
#   firewall                                  rules TAB <file> TAB file TAB <base64> | rules TAB <file> TAB absent for
#                                             ufw's user.rules and user6.rules; saved TAB <tool> TAB <base64> for
#                                             iptables-save, ip6tables-save and nft's ruleset, each that ran
#   docker-logs <container> <since> <lines>
#   stat <sourceId>…                          per id: <id> TAB 0|1 TAB <inode> TAB <size> for the file and its .1,
#                                             or <id> TAB missing | refused | unlisted
#   log <sourceId> <inode> <offset> <bytes>   the bytes from <offset> of whichever of the file and its .1 has <inode>
# A refused call prints nothing to stdout and exits 2; a log that isn't listed, or not there, exits 3.

set -u
IFS=$' \t\n'
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export LC_ALL=C
umask 077

# Lengths are checked apart from the patterns: some regex libraries take no bound over 255.
ID_RE='^[A-Za-z0-9:._/@+-]+$'
PATH_RE='^/var/log/[A-Za-z0-9._/@+-]+$'
CONTAINER_RE='^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$'
UINT_RE='^[0-9]{1,15}$'
USER_RE='^[a-z_][a-z0-9_-]{0,31}[$]?$'
DPKG_VERSION_RE='^[0-9][A-Za-z0-9.+~:-]*$'

# is_id <text>: a source id, at most 256 characters; is_log_path <path>: a plain path under /var/log, at most 1,009.
is_id() { [ "${#1}" -le 256 ] && [[ $1 =~ $ID_RE ]]; }
is_log_path() {
  [ "${#1}" -le 1009 ] && [[ $1 =~ $PATH_RE ]] || return 1
  case "/$1/" in */../* | */./*) return 1 ;; esac
}

refuse() {
  echo 'monitor-read: refused' >&2
  exit 2
}
# arity <got> <wanted>: exactly that many arguments.
arity() { [ "$1" -eq "$2" ] || refuse; }
t() { if command -v timeout >/dev/null 2>&1; then timeout "$MONITOR_READ_SECONDS" "$@"; else "$@"; fi; }
cap() { head -c "$MONITOR_READ_OUTPUT_MAX"; }

# root_only <path>: root's, and neither its group nor others may write it.
root_only() {
  local s
  s=$(stat -c '%u %a' -- "$1" 2>/dev/null) || return 1
  [[ $s =~ ^0\ [0-7]?[0-7][0145][0145]$ ]]
}

# The sources file is root's alone, in a folder of root's alone: a regular file, not a link.
sources_ok() {
  [ -f "$MONITOR_READ_SOURCES" ] && [ ! -L "$MONITOR_READ_SOURCES" ] || return 1
  root_only "$MONITOR_READ_SOURCES" && root_only "${MONITOR_READ_SOURCES%/*}"
}

# source_path <id>: the path the sources file lists for <id>, plain and under /var/log; fails when it isn't listed.
source_path() {
  local id path rest
  sources_ok || return 1
  while IFS=$'\t' read -r id path rest; do
    [ "$id" = "$1" ] || continue
    [ -z "$rest" ] && is_log_path "$path" || return 1
    printf '%s' "$path"
    return 0
  done < <(head -c 65536 -- "$MONITOR_READ_SOURCES")
  return 1
}

# safe_folder <folder>: a folder of root's that nobody else can write, but Ubuntu's syslog group.
safe_folder() {
  local s user group mode type
  s=$(stat -c '%U %G %a %F' -- "$1" 2>/dev/null) || return 1
  read -r user group mode type <<<"$s"
  [ "$user" = root ] && [ "$type" = directory ] && [[ $mode =~ ^[0-7]{3,4}$ ]] || return 1
  mode=$((8#$mode))
  [ $((mode & 2)) -eq 0 ] || return 1
  [ $((mode & 16)) -eq 0 ] || [ "$group" = syslog ]
}

# checked <path>: prints "<inode> <size>" of a regular file with one link in safe folders; 1 when unsafe, 2 when it
# isn't there.
checked() {
  local dir=/var/log rel s inode links size type
  [ -e "$1" ] || [ -L "$1" ] || return 2
  [ "$(head -c 1 /proc/sys/fs/protected_hardlinks 2>/dev/null)" = 1 ] || return 1
  safe_folder "$dir" || return 1
  rel=${1#/var/log/}
  while [[ $rel == */* ]]; do
    dir=$dir/${rel%%/*}
    rel=${rel#*/}
    safe_folder "$dir" || return 1
  done
  s=$(stat -c '%i %h %s %F' -- "$1" 2>/dev/null) || return 1
  read -r inode links size type <<<"$s"
  [ "$links" = 1 ] || return 1
  [ "$type" = 'regular file' ] || [ "$type" = 'regular empty file' ] || return 1
  printf '%s %s' "$inode" "$size"
}

read_stat() {
  local id path which file s code
  [ "$#" -ge 1 ] && [ "$#" -le "$MONITOR_READ_IDS_MAX" ] || refuse
  for id in "$@"; do is_id "$id" || refuse; done
  for id in "$@"; do
    if ! path=$(source_path "$id"); then
      printf '%s\tunlisted\n' "$id"
      continue
    fi
    for which in 0 1; do
      file=$path
      [ "$which" = 0 ] || file=$path.1
      s=$(checked "$file")
      code=$?
      if [ "$code" -eq 0 ]; then
        printf '%s\t%s\t%s\t%s\n' "$id" "$which" "${s%% *}" "${s#* }"
      elif [ "$which" = 0 ]; then
        if [ "$code" -eq 2 ]; then printf '%s\tmissing\n' "$id"; else printf '%s\trefused\n' "$id"; fi
        break
      fi
    done
  done
}

read_log() {
  local path file s
  arity "$#" 4
  is_id "$1" && [[ $2 =~ ^[0-9]{1,20}$ && $3 =~ $UINT_RE && $4 =~ $UINT_RE ]] || refuse
  [ "$4" -le "$MONITOR_READ_LOG_MAX" ] || refuse
  path=$(source_path "$1") || exit 3
  for file in "$path" "$path.1"; do
    s=$(checked "$file") || continue
    [ "${s%% *}" = "$2" ] || continue
    t tail -c "+$(($3 + 1))" -- "$file" 2>/dev/null </dev/null | head -c "$4"
    exit 0
  done
  exit 3
}

read_admins() {
  local group user list
  arity "$#" 0
  for group in "${MONITOR_READ_ADMIN_GROUPS[@]}"; do
    getent group -- "$group" 2>/dev/null | cut -d: -f4 | tr ',' '\n'
  done | sort -u | head -n "$MONITOR_READ_ADMINS_MAX" | while IFS= read -r user; do
    [[ $user =~ $USER_RE ]] || continue
    if list=$(t sudo -n -l -U "$user" 2>/dev/null </dev/null); then
      case "$list" in *NOPASSWD*) printf '%s\tyes\n' "$user" ;; *) printf '%s\tno\n' "$user" ;; esac
    else
      printf '%s\t\n' "$user"
    fi
  done
}

read_firewall() {
  local file tool out
  arity "$#" 0
  for file in user.rules user6.rules; do
    if [ -f "/etc/ufw/$file" ]; then
      printf 'rules\t%s\tfile\t' "$file"
      head -c "$((MONITOR_READ_RULES_MAX + 1))" -- "/etc/ufw/$file" | base64 | tr -d '\n'
      printf '\n'
    else
      printf 'rules\t%s\tabsent\n' "$file"
    fi
  done
  for tool in iptables-save ip6tables-save nft; do
    command -v "$tool" >/dev/null 2>&1 || continue
    if [ "$tool" = nft ]; then out=$(t nft list ruleset 2>/dev/null </dev/null); else out=$(t "$tool" 2>/dev/null </dev/null); fi ||
      continue
    printf 'saved\t%s\t' "$tool"
    printf '%s\n' "$out" | head -c "$MONITOR_READ_OUTPUT_MAX" | base64 | tr -d '\n'
    printf '\n'
  done
}

# needrestart_safe: whether the installed needrestart is one root may run (servers/monitor-read.ts): upstream
# MONITOR_READ_NEEDRESTART_FIXED or later, or at least this release's patched build. The release comes from
# /etc/os-release, never from the caller, so no login can name one whose patched build is older than its own.
needrestart_safe() {
  local v u id ver e
  v=$(dpkg-query -W -f '${Version}' needrestart 2>/dev/null </dev/null) || return 1
  [[ ${#v} -le 128 && $v =~ $DPKG_VERSION_RE ]] || return 1
  u=${v#*:}
  u=${u%-*}
  dpkg --compare-versions "$u" ge "$MONITOR_READ_NEEDRESTART_FIXED" 2>/dev/null && return 0
  id=$(sed -n 's/^ID=//p' /etc/os-release 2>/dev/null | head -n 1 | tr -d "\"'")
  ver=$(sed -n 's/^VERSION_ID=//p' /etc/os-release 2>/dev/null | head -n 1 | tr -d "\"'")
  for e in "${MONITOR_READ_NEEDRESTART_PATCHED[@]}"; do
    [ "${e%%=*}" = "$id:$ver" ] && dpkg --compare-versions "$v" ge "${e#*=}" 2>/dev/null && return 0
  done
  return 1
}

[ "$#" -ge 1 ] || refuse
command=$1
shift
case "$command" in
  sshd) arity "$#" 0 && t sshd -T 2>/dev/null </dev/null | cap ;;
  ports) arity "$#" 0 && t ss -Hltnup 2>/dev/null </dev/null | cap ;;
  admins) read_admins "$@" ;;
  firewall) read_firewall "$@" ;;
  supervisor) arity "$#" 0 && t "${MONITOR_READ_SUPERVISOR[@]}" 2>&1 </dev/null | cap ;;
  docker-ps) arity "$#" 0 && t "${MONITOR_READ_DOCKER[@]}" 2>/dev/null </dev/null | cap ;;
  needrestart)
    arity "$#" 0
    needrestart_safe || refuse
    t "${MONITOR_READ_NEEDRESTART[@]}" 2>/dev/null </dev/null | cap
    ;;
  livepatch) arity "$#" 0 && t "${MONITOR_READ_LIVEPATCH[@]}" 2>/dev/null </dev/null | cap ;;
  docker-logs)
    arity "$#" 3
    [[ $1 =~ $CONTAINER_RE && $2 =~ $UINT_RE && $3 =~ ^[0-9]{1,4}$ ]] || refuse
    t docker logs --timestamps --since "$2" --tail "$3" -- "$1" 2>&1 </dev/null | cap
    ;;
  stat) read_stat "$@" ;;
  log) read_log "$@" ;;
  *) refuse ;;
esac

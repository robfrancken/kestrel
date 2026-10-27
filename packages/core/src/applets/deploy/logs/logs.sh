# The deploy applet's log reads (deploy Phase 4 plan §3.2, DEPLOY-39), run on the Server as the SSH login with
# `bash -c`, after the core's shellQuote'd LOGS_* assignments. Nothing here runs as root but the core's own argv
# (LOGS_STAT, LOGS_READ, LOGS_FOLLOW), each one of the shapes changes/script.ts allows, run as `sudo -n -- <argv>`, or as
# it is when the login is root. Everything after it in the pipe (the window, the cut and the mask) runs as the login.
# Lines are cut on their bytes before awk masks them, so a 2 GB line never sits whole in memory, and the mask is
# mask.awk with the values of the app's .env, which never leave the Server (DEPLOY-14).

PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"

say() { local IFS=$'\037'; printf '\036%s\037%s\n' "$LOGS_MARKER" "$*"; }

# mawk (Ubuntu's and Debian's awk) reads a pipe in blocks unless it is interactive, which would hold a follow's lines
# back; gawk and BSD awk pass lines on as they come and don't know the flag.
LOGS_AWK_FLAGS=()
case "$(awk -W version </dev/null 2>&1 || true)" in *mawk*) LOGS_AWK_FLAGS=(-W interactive) ;; esac

# How root's argv runs: as it is for root, or through passwordless sudo, which never asks for a password.
logs_root() {
  LOGS_AS=()
  [ "$(id -u)" = 0 ] && return 0
  command -v sudo >/dev/null 2>&1 || return 1
  timeout 5 sudo -n true </dev/null >/dev/null 2>&1 || return 1
  LOGS_AS=(sudo -n --)
}

# A read as root needs root; the app's own is the login's.
logs_as() {
  LOGS_AS=()
  [ "$LOGS_ROOT" = 1 ] || return 0
  logs_root && return 0
  say status noroot >&2
  return 1
}

logs_mask() {
  if [ ! -f "$LOGS_ENV" ] || [ ! -r "$LOGS_ENV" ]; then cat; return; fi
  LC_ALL=C awk ${LOGS_AWK_FLAGS[@]+"${LOGS_AWK_FLAGS[@]}"} -v env="$LOGS_ENV" "$LOGS_MASK_PROGRAM"
}

# A read's window, at most 256 KiB and one byte: with LOGS_SKIP, its first record is the end of a line that began
# before the window, and goes. Only the last LOGS_LINES stay, each cut at LOGS_CUT bytes. The bytes of the lines that
# went go to stderr, so the core knows where the first line starts.
LOGS_WINDOW='{ line[NR] = $0 }
END {
  first = (skip && NR > 1) ? 2 : 1
  if (NR - first + 1 > max) first = NR - max + 1
  dropped = 0
  for (i = 1; i < first; i++) dropped += length(line[i]) + 1
  printf "\036%s\037from\037%d\n", k, dropped > "/dev/stderr"
  for (i = first; i <= NR; i++) print substr(line[i], 1, cut)
}'

# The app's log is laravel.log or a daily laravel-YYYY-MM-DD.log, whichever was written last. Root's sources are
# stat'ed with their folders through one argv; the core judges what it says.
logs_check() {
  local f='' g line
  for g in "$LOGS_APP_DIR"/laravel.log "$LOGS_APP_DIR"/laravel-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].log; do
    [ -f "$g" ] && [ -r "$g" ] || continue
    if [ -z "$f" ] || [ "$g" -nt "$f" ]; then f=$g; fi
  done
  [ -z "$f" ] || say app "${f##*/}" "$(wc -c < "$f" | tr -d ' ')"
  [ "${#LOGS_STAT[@]}" -gt 0 ] || return 0
  if ! logs_root; then
    say root 0
    return 0
  fi
  say root 1
  while IFS= read -r line; do say stat "$line"; done < <(${LOGS_AS[@]+"${LOGS_AS[@]}"} "${LOGS_STAT[@]}" 2>/dev/null </dev/null | head -c 65536)
}

logs_read() {
  logs_as || return 0
  ${LOGS_AS[@]+"${LOGS_AS[@]}"} "${LOGS_READ[@]}" 2>/dev/null </dev/null | head -c "$LOGS_BYTES" |
    LC_ALL=C awk -v k="$LOGS_MARKER" -v skip="$LOGS_SKIP" -v max="$LOGS_LINES" -v cut="$LOGS_CUT" "$LOGS_WINDOW" |
    logs_mask
  say status "${PIPESTATUS[0]}" >&2
}

# A follow: root's tail (bounded by its own timeout) into the cut and the mask. The core ends stdin to stop it
# (unfollow, its window gone, the core closing); the watcher then stops the tail at once, which would otherwise wait for
# its next line or its timeout. Its output is the channel's only while it reads.
logs_follow() {
  logs_as || return 0
  local cut=(cut -b "1-$LOGS_CUT")
  if command -v stdbuf >/dev/null 2>&1; then cut=(stdbuf -oL "${cut[@]}"); fi
  exec 3<&0
  ${LOGS_AS[@]+"${LOGS_AS[@]}"} "${LOGS_FOLLOW[@]}" 2>/dev/null </dev/null > >("${cut[@]}" | logs_mask) &
  local reader=$!
  { cat <&3 >/dev/null 2>&1; kill -TERM "$reader" 2>/dev/null; } >/dev/null 2>&1 &
  local watcher=$!
  exec 3<&-
  wait "$reader"
  kill "$watcher" 2>/dev/null
}

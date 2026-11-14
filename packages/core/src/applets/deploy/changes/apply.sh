# The change-set job library (deploy Phase 2 plan §3.1): static text that changes/script.ts appends after the values it
# sets, followed by one line per step and operation. Nothing here is interpolated by the core. Every value arrives in a
# JOB_* variable or array, shell-quoted by the builder, and is used only inside double quotes; operation indexes are
# integers the builder wrote.
#
# The job runs detached as the SSH user. Each privileged action is one argv run as root (`sudo -n -- <argv>`, or as it
# is when the SSH user is root): the change set's own commands exactly as shown, and this library's fixed file
# handling (test, cat, cp -p, install, rm, ln, readlink, mkdir, ps, find for a heartbeat file's mode, and apt-mark for an
# upgrade's dependencies) and, for the firewall, its timed revert (setsid -f nohup bash revert.sh). Events are lines "\x1e<marker>\x1f<JSON>"; every
# other line is output of the step that is running. On exit it writes job.status with the same outcome as its last
# event.

set -Eeuo pipefail
umask 077
# sshd's PATH leaves out the sbin folders on Debian, where nginx, php-fpm and ufw live (sudo uses its secure_path).
PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"

JOB_STEP_NOW=''           # the step that is running, for the traps
JOB_DONE=false            # the body reached its end
JOB_INTERRUPTED=false     # TERM, INT or HUP arrived (a cancel or the watchdog)
JOB_RESULT=failed
JOB_REASON=''             # serverLocked or changedSincePlan (before anything was written, unless a revert ran),
                          # firewallReverted or sshReverted (no new connection confirmed the change in time), or
                          # sshdOverridden (sshd wouldn't use what was written)
JOB_FAILED_STEP=''
JOB_EXIT_CODE=''
JOB_REVERTED=false
JOB_REVERT=''             # how the revert went (restored, checkFailed, reloadFailed, restoreFailed); '' when none ran
JOB_LOCK_HELD=false
JOB_RELOADING=false       # the reload step began: a revert reloads again
JOB_TOUCHED=()            # operation indexes of the files and links written so far, in order
JOB_TOUCHED_COUNT=0
JOB_LINK_HAD=()           # per link operation: 1 when a link was there before, 0 when nothing was
JOB_LINK_WAS=()           # and where it pointed
JOB_WATCHDOG=''
JOB_UFW=/etc/ufw          # ufw's folder: its rule files and its switch
JOB_FW_ACTIVE=false       # whether ufw was on before the change
JOB_GUARD_ARMED=false     # a timed revert (the firewall's or sshd's) is armed and nothing has settled it yet
JOB_GUARD_SINCE=0         # when the revert was armed (seconds since the epoch)
JOB_GUARD_KIND=''         # firewall or sshd: whose revert.sh is armed
JOB_SSHD_REVERT_ARGS=()   # sshd's revert: each written file's operation index, path, and whether it had a backup
JOB_AUTO=()               # the packages an upgrade pins that apt had installed as dependencies

job_now() { date -u +%Y-%m-%dT%H:%M:%S.%3NZ; }

job_event() { printf '\036%s\037%s\n' "$JOB_MARKER" "$1"; }

job_step() { # <id> <state> [exit code]
  job_event "{\"type\":\"step\",\"id\":\"$1\",\"state\":\"$2\",\"at\":\"$(job_now)\",\"exitCode\":${3:-null}}"
}

job_begin() { JOB_STEP_NOW=$1; job_step "$1" running; }

job_end() { JOB_STEP_NOW=''; job_step "$1" ok 0; }

job_say() { printf '%s\n' "$*"; }

job_json_or_null() { if [ -z "$1" ]; then printf 'null'; else printf '"%s"' "$1"; fi; }

# Runs its argv as root, with umask 022 as an administrator's commands have: the job's own 077 would leave what apt,
# dpkg and the tools write (keyrings, package lists, certificates) unreadable to the services that read them.
job_root() { (umask 022; if $JOB_SUDO; then exec sudo -n -- "$@"; else exec "$@"; fi); }

# Runs its argv in a session of its own, so a cancel's TERM to the job's process group never interrupts dpkg: the
# trap waits for the command to end (util-linux setsid; without it, the command runs as it is).
job_shielded() { if command -v setsid >/dev/null 2>&1; then setsid -w "$@"; else "$@"; fi; }

# The SHA-256 of a file as root reads it.
job_hash() { job_root cat -- "$1" | sha256sum | cut -d ' ' -f 1; }

job_refuse() { # <reason> <message>
  JOB_REASON=$1
  job_say "$2"
  exit 75
}

job_changed() {
  if [ "$JOB_TOUCHED_COUNT" -eq 0 ]; then
    job_refuse changedSincePlan "$1 changed on the server since these changes were made: nothing was written."
  fi
  job_refuse changedSincePlan "$1 changed on the server while these changes were written: the files written before it go back."
}

# Operation <i> of the change set as an argv, run as root when the change set says sudo. The log shows it without the
# Let's Encrypt email, which certbot gets and no log keeps (review of #293; `[not stored]` is records.ts's
# EMAIL_NOT_STORED).
job_command() { # <operation index>
  local -a argv shown
  local arg hide=false
  argv=("${JOB_ARGV[@]:${JOB_ARGV_AT[$1]}:${JOB_ARGC[$1]}}")
  for arg in "${argv[@]}"; do
    if $hide; then
      shown+=('[not stored]')
      hide=false
    elif [ "$arg" = --email ]; then
      shown+=("$arg")
      hide=true
    elif [[ $arg == --email=* ]]; then
      shown+=('--email=[not stored]')
    else
      shown+=("$arg")
    fi
  done
  job_say "\$ ${shown[*]}"
  if [ "${JOB_CMD_SUDO[$1]}" = 1 ]; then (umask 022; exec sudo -n -- "${argv[@]}"); else (umask 022; exec "${argv[@]}"); fi
}

# ── The server lock ──────────────────────────────────────────────────────────────────────────────────────────────
# One folder for every change to this server, from any machine or SSH user: `mkdir` is atomic, it is made by root (so
# it is root's even in a world-writable /run/lock), and /run is emptied at boot. owner.json names the job, one field
# per line. A lock whose job is no longer running (its pid isn't that job's script, as root sees every process) is
# stale: a takeover first makes `<lock>.takeover-<job id>`, which only one job can, and leaves it, so two jobs that
# both found the same stale lock never both take it over.

job_owner_field() { # <owner.json text> <field>: an id or a number, from its own line
  printf '%s\n' "$1" | sed -n "s/^\"$2\":\"\{0,1\}\([A-Za-z0-9_-]*\)\"\{0,1\},\{0,1\}\$/\1/p" | head -n 1
}

# Whether the job <id> still runs as <pid>, as root sees every process: 0 it does, 1 it doesn't, 2 can't tell (no ps,
# or ps or /proc failing), which never counts as gone. /proc/<pid>/cmdline where there is one, else ps.
job_owner_runs() { # <job id> <pid>
  local args code=0
  if [ -r /proc/self/cmdline ]; then
    [ -e "/proc/$2" ] || return 1
    args=$(job_root cat -- "/proc/$2/cmdline" 2>/dev/null | tr '\000' ' ') || return 2
  else
    command -v ps >/dev/null 2>&1 || return 2
    args=$(job_root ps -o args= -p "$2" 2>/dev/null) || code=$?
    # ps answers 1 when no process has the pid; anything else is a failure.
    [ "$code" -eq 0 ] || { [ "$code" -eq 1 ] && return 1; return 2; }
  fi
  case "$args" in *"/jobs/$1/job.sh"*) return 0 ;; esac
  return 1
}

job_lock() {
  local owner held pid key
  job_begin lock
  # A scheduled shutdown holds the server too (monitor applet design §4.9): nothing changes until the reboot is over,
  # or cancelled.
  if job_root test -e /run/systemd/shutdown/scheduled; then
    job_refuse serverLocked "A reboot or shutdown is scheduled on this server: changes wait until it is over, or cancelled."
  fi
  if ! job_root mkdir -m 0755 -- "$JOB_LOCK" 2>/dev/null; then
    if job_root test -L "$JOB_LOCK" || ! job_root test -d "$JOB_LOCK" || ! job_root test -O "$JOB_LOCK"; then
      job_refuse serverLocked "$JOB_LOCK is not a folder root owns: no change can take the server lock."
    fi
    owner=$(job_root cat -- "$JOB_LOCK/owner.json" 2>/dev/null || true)
    held=$(job_owner_field "$owner" jobId)
    pid=$(job_owner_field "$owner" pid)
    [[ "$held" =~ ^job_[A-Za-z0-9-]{1,64}$ ]] || held=''
    [[ "$pid" =~ ^[0-9]{1,10}$ ]] || pid=''
    if [ -n "$held" ] && [ -n "$pid" ]; then
      case "$(job_owner_runs "$held" "$pid"; printf '%s' "$?")" in
        0) job_refuse serverLocked "Another change holds the lock on this server: $owner" ;;
        2) job_refuse serverLocked "Can't tell whether the change holding the lock on this server still runs: $owner" ;;
      esac
      key=$held
    elif [ -n "$(find "$JOB_LOCK" -maxdepth 0 -mmin -1 2>/dev/null)" ]; then
      job_refuse serverLocked "Another change is taking the lock on this server."
    else
      # Left by a job killed before it wrote owner.json: its folder's inode tells one such lock from the next.
      key=$(ls -di -- "$JOB_LOCK" 2>/dev/null | awk '{print $1}')
      [[ "$key" =~ ^[0-9]+$ ]] || job_refuse serverLocked "Can't tell this server's lock apart from an earlier one."
      key="noowner-$key"
    fi
    job_root mkdir -m 0755 -- "$JOB_LOCK.takeover-$key" 2>/dev/null ||
      job_refuse serverLocked "Another change is taking over the lock on this server."
    job_say "Taking over the lock left by ${held:-a job that is gone}, which is no longer running."
    job_root rm -rf -- "$JOB_LOCK"
    job_root mkdir -m 0755 -- "$JOB_LOCK" 2>/dev/null ||
      job_refuse serverLocked "Another change took the lock on this server first."
  fi
  JOB_LOCK_HELD=true
  printf '{\n"jobId":"%s",\n"pid":%s,\n"by":%s,\n"since":"%s"\n}\n' "$JOB_ID" "$$" "$JOB_BY_JSON" "$(job_now)" \
    > "$JOB_RUN/owner.json"
  job_root install -m 0644 -- "$JOB_RUN/owner.json" "$JOB_LOCK/owner.json"
  job_end lock
}

job_unlock() {
  local held
  $JOB_LOCK_HELD || return 0
  job_begin unlock
  held=$(job_owner_field "$(job_root cat -- "$JOB_LOCK/owner.json" 2>/dev/null || true)" jobId)
  if [ "$held" = "$JOB_ID" ]; then
    if ! job_root rm -rf -- "$JOB_LOCK"; then
      job_say "Could not remove the lock $JOB_LOCK: the next change takes it over once this job has ended."
      JOB_LOCK_HELD=false
      JOB_STEP_NOW=''
      job_step unlock failed 1
      return 0
    fi
  else
    job_say "The lock is no longer this job's, so it stays."
  fi
  JOB_LOCK_HELD=false
  job_end unlock
}

# ── The steps ────────────────────────────────────────────────────────────────────────────────────────────────────

# Every file is as the change set saw it: the same SHA-256, or still absent when it was new. Nothing is touched before.
# Each heartbeat file the core wrote before the job (deploy Phase 4 plan §3.5) is a regular file of root's, 0600.
job_verify() {
  local i p
  job_begin verify
  for i in ${JOB_FILES[@]+"${JOB_FILES[@]}"}; do
    p=${JOB_PATH[$i]}
    if [ -z "${JOB_BEFORE_HASH[$i]}" ]; then
      if job_root test -e "$p" || job_root test -L "$p"; then job_changed "$p"; fi
    elif job_root test -L "$p" || ! job_root test -f "$p" || [ "$(job_hash "$p")" != "${JOB_BEFORE_HASH[$i]}" ]; then
      job_changed "$p"
    fi
  done
  for p in ${JOB_SECRETS[@]+"${JOB_SECRETS[@]}"}; do
    if job_root test -L "$p" || ! job_root test -f "$p" || ! job_root test -O "$p" ||
      [ -z "$(job_root find "$p" -maxdepth 0 -perm 600 2>/dev/null)" ]; then
      job_changed "$p"
    fi
  done
  [ "${#JOB_PINS[@]}" -eq 0 ] || job_upgrade_check
  [ "${#JOB_DNF_PINS[@]}" -eq 0 ] || job_dnf_check
  job_end verify
}

# The updates as planned, still (monitor applet design §4.9): apt simulates the plan's upgrade again, as the SSH user,
# and must install exactly the pinned versions and remove nothing. Anything else stops the job before it installs.
job_upgrade_check() {
  local -a names
  local pin name line out want got
  for pin in "${JOB_PINS[@]}"; do names+=("${pin%%=*}"); done
  out=$(LC_ALL=C apt-get -s -o Debug::NoLocking=1 install --only-upgrade -o Dpkg::Options::=--force-confold \
    "${names[@]}" 2>/dev/null </dev/null) ||
    job_refuse changedSincePlan "apt couldn't simulate the updates again: nothing was installed."
  if printf '%s\n' "$out" | grep -q '^Remv '; then
    job_refuse changedSincePlan "apt would now remove a package to install these updates: nothing was installed."
  fi
  got=$(printf '%s\n' "$out" | sed -n 's/^Inst \([^ ]*\) \(\[[^]]*\] \)\{0,1\}(\([^ ]*\) .*/\1=\3/p' | LC_ALL=C sort)
  want=$(printf '%s\n' "${JOB_PINS[@]}" | LC_ALL=C sort)
  [ "$got" = "$want" ] ||
    job_refuse changedSincePlan "The updates apt would install changed since the plan: nothing was installed."
  job_say "apt would install exactly the ${#JOB_PINS[@]} planned versions."
  # apt marks each package it upgrades by name as installed by hand: note those it had as dependencies, each of them
  # one of the names pinned, so job_upgrade_marks puts them back.
  while IFS= read -r line; do
    for name in "${names[@]}"; do [ "$line" != "$name" ] || JOB_AUTO+=("$name"); done
  done < <(apt-mark showauto "${names[@]}" 2>/dev/null </dev/null || true)
}

# The updates as planned, still, on the RHEL family: dnf's check for updates, read again as root with its metadata as
# the plan left it, must still offer each pinned build (its NEVRA). Anything else stops the job before it installs.
job_dnf_check() {
  local out status=0 got pin
  # 100: updates are offered (0: none); under errexit, the status is taken rather than ending the job.
  out=$(job_root env LC_ALL=C dnf -q check-update 2>/dev/null </dev/null) || status=$?
  [ "$status" -eq 100 ] ||
    job_refuse changedSincePlan "dnf couldn't check the updates again, or offers none now: nothing was installed."
  got=$(printf '%s\n' "$out" | awk "$JOB_DNF_AWK" |
    awk '{ n = $1; a = $1; v = $2; sub(/\.[^.]*$/, "", n); sub(/^.*\./, "", a); sub(/^0:/, "", v); print n "-" v "." a }')
  for pin in "${JOB_DNF_PINS[@]}"; do
    grep -qxF -- "$pin" <<<"$got" ||
      job_refuse changedSincePlan "The updates dnf offers changed since the plan: nothing was installed."
  done
  job_say "dnf still offers exactly the ${#JOB_DNF_PINS[@]} planned versions."
}

# The dependencies an upgrade installed by name, marked as dependencies again (so autoremove still sees them).
job_upgrade_marks() {
  [ "${#JOB_AUTO[@]}" -gt 0 ] || return 0
  job_root apt-mark auto "${JOB_AUTO[@]}" >/dev/null ||
    job_say "Could not mark ${JOB_AUTO[*]} as installed as dependencies again: apt autoremove leaves them."
}

# The heartbeat files the change no longer needs, once every step went well. What they held is gone with them.
job_secrets_drop() {
  local p
  for p in ${JOB_SECRETS_DROP[@]+"${JOB_SECRETS_DROP[@]}"}; do
    job_root rm -f -- "$p" || job_say "Could not remove $p."
  done
}

# A job that didn't end well removes each heartbeat file the core made for it, and keeps one it replaced.
job_secrets_undo() {
  local k p
  for k in ${JOB_SECRETS[@]+"${!JOB_SECRETS[@]}"}; do
    [ "${JOB_SECRETS_NEW[$k]}" = 1 ] || continue
    p=${JOB_SECRETS[$k]}
    if job_root rm -f -- "$p"; then job_say "Removed $p"; else job_say "Could not remove $p."; fi
  done
}

job_apt() { # <apt-get arguments>
  if $JOB_SUDO; then
    (umask 022; job_shielded sudo -n -- env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 "$@")
  else
    (umask 022; job_shielded env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 "$@")
  fi
}

job_dnf() { # <dnf arguments>
  if $JOB_SUDO; then
    (umask 022; job_shielded sudo -n -- dnf "$@")
  else
    (umask 022; job_shielded dnf "$@")
  fi
}

# Packages stay installed whatever happens next: a revert never uninstalls.
job_packages() {
  local source
  job_begin packages
  for source in ${JOB_SOURCES[@]+"${JOB_SOURCES[@]}"}; do
    if $JOB_SUDO; then
      (umask 022; job_shielded sudo -n -- add-apt-repository -y "$source")
    else
      (umask 022; job_shielded add-apt-repository -y "$source")
    fi
  done
  if [ "${#JOB_INSTALL[@]}" -gt 0 ]; then
    job_apt update
    job_apt -y --no-install-recommends install "${JOB_INSTALL[@]}"
  fi
  if [ "${#JOB_REMOVE[@]}" -gt 0 ]; then job_apt -y remove "${JOB_REMOVE[@]}"; fi
  job_end packages
}

# Operation <i>: an upgrade as approved, its packages pinned and local config files kept (its argv as shown), through apt
# with the engine's non-interactive options, in a session of its own as `packages` runs it.
job_upgrade() { # <operation index>
  local -a argv
  argv=("${JOB_ARGV[@]:${JOB_ARGV_AT[$1]}:${JOB_ARGC[$1]}}")
  job_say "\$ ${argv[*]}"
  if [ "${argv[0]}" = dnf ]; then job_dnf "${argv[@]:1}"; else job_apt "${argv[@]:1}"; fi
}

job_files_begin() {
  job_begin files
  mkdir -m 700 -- "$JOB_RUN/files" "$JOB_RUN/backup"
}

# Operation <i>: a managed file written or removed, after a backup of the file it replaces (checked against the
# change set's hash once more, now that the backup can't change).
job_file() { # <operation index>
  local i=$1 p=${JOB_PATH[$1]}
  if [ -n "${JOB_BEFORE_HASH[$i]}" ]; then
    job_root cp -p -- "$p" "$JOB_RUN/backup/$i"
    [ "$(job_hash "$JOB_RUN/backup/$i")" = "${JOB_BEFORE_HASH[$i]}" ] || job_changed "$p"
  fi
  JOB_TOUCHED[$JOB_TOUCHED_COUNT]=$i
  JOB_TOUCHED_COUNT=$((JOB_TOUCHED_COUNT + 1))
  if [ "${JOB_WRITE[$i]}" = 1 ]; then
    printf '%s' "${JOB_AFTER[$i]}" > "$JOB_RUN/files/$i"
    job_root install -o "${JOB_OWNER[$i]}" -g "${JOB_GROUP[$i]}" -m "${JOB_MODE[$i]}" -- "$JOB_RUN/files/$i" "$p"
    job_say "Wrote $p"
  else
    job_root rm -f -- "$p"
    job_say "Removed $p"
  fi
}

# Operation <i>: a site's link made or removed (its argv as shown), after noting where it pointed, for a revert. A
# file in its place isn't a link {brand} made: the job fails rather than replace it.
job_link() { # <operation index>
  local i=$1 l=${JOB_LINK[$1]}
  if job_root test -L "$l"; then
    JOB_LINK_HAD[$i]=1
    JOB_LINK_WAS[$i]=$(job_root readlink -- "$l")
  elif job_root test -e "$l"; then
    job_say "$l is not a link: it stays as it is."
    exit 1
  else
    JOB_LINK_HAD[$i]=0
  fi
  JOB_TOUCHED[$JOB_TOUCHED_COUNT]=$i
  JOB_TOUCHED_COUNT=$((JOB_TOUCHED_COUNT + 1))
  job_command "$i"
}

job_reload_begin() {
  JOB_RELOADING=true
  job_begin reload
}

# Puts back every file and link written, newest first, replacing whatever is at the path now (a file swapped for a link
# is never written through). Then it validates again and, once the validators pass, reloads again when the reload had
# begun: never a config that failed its check. JOB_REVERT says how it went, for the outcome.
job_revert() {
  local k i restored=true checked=true reloaded=true
  job_begin revert
  for ((k = JOB_TOUCHED_COUNT - 1; k >= 0; k--)); do
    i=${JOB_TOUCHED[$k]}
    if [ -n "${JOB_LINK[$i]:-}" ]; then
      if [ "${JOB_LINK_HAD[$i]:-0}" = 1 ]; then
        job_root ln -sfn -- "${JOB_LINK_WAS[$i]}" "${JOB_LINK[$i]}" || restored=false
      else
        job_root rm -f -- "${JOB_LINK[$i]}" || restored=false
      fi
    elif [ -n "${JOB_BEFORE_HASH[$i]}" ]; then
      if job_root cp -p --remove-destination -- "$JOB_RUN/backup/$i" "${JOB_PATH[$i]}"; then
        job_say "Restored ${JOB_PATH[$i]}"
      else
        restored=false
      fi
    elif job_root rm -f -- "${JOB_PATH[$i]}"; then
      job_say "Removed ${JOB_PATH[$i]}"
    else
      restored=false
    fi
  done
  $restored || job_say "Some files could not be put back: they may still hold the new text."
  for i in ${JOB_VALIDATE[@]+"${JOB_VALIDATE[@]}"}; do job_command "$i" || checked=false; done
  if ! $checked; then
    job_say "The restored files don't pass their check, so nothing was reloaded."
  elif $JOB_RELOADING; then
    for i in ${JOB_RELOAD[@]+"${JOB_RELOAD[@]}"}; do job_command "$i" || reloaded=false; done
    $reloaded || job_say "The restored files pass their check, but reloading them failed."
  fi
  JOB_REVERTED=$restored
  if ! $restored; then
    JOB_REVERT=restoreFailed
  elif ! $checked; then
    JOB_REVERT=checkFailed
  elif ! $reloaded; then
    JOB_REVERT=reloadFailed
  else
    JOB_REVERT=restored
  fi
  JOB_STEP_NOW=''
  if [ "$JOB_REVERT" = restored ]; then job_step revert ok 0; else job_step revert failed 1; fi
}

# ── The firewall's lockout guard (deploy Phase 2 plan §3.5) ─────────────────────────────────────────────────────
# A firewall change set is ufw argv only. Before the first one, the job saves ufw's rule files into the run folder and
# arms a revert, as root, in a session of its own, so it outlives the job and the SSH connection: JOB_GUARD_SECONDS
# later it puts both files back and reloads ufw, or turns ufw off again when it was off. Only the core settles it the
# other way, from an SSH connection it opened after the change, which proves this machine still reaches the server:
# that connection creates `guard.settled` as a file, in one exclusive create, so a confirm is never half made
# (jobs/guard.ts; review of #294). The revert makes a folder of that name before it touches anything, so whichever
# comes first decides and the other changes nothing. The job waits in its `guard` step for one of them; a failure or a
# cancel before then puts the rules back at once, the same way.

# revert.sh <run folder> <seconds> <ufw was on: true|false> <ufw folder>, as root. With 0 seconds it runs at once.
IFS= read -r -d '' JOB_FW_REVERT <<'REVERT' || true
# The firewall's timed revert, written by a change-set job.
set -u
run=$1 dir=$4
PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"
[ "$2" -eq 0 ] || printf '%s\n' "$$" > "$run/revert.pid"
sleep "$2"
mkdir -- "$run/guard.settled" 2>/dev/null || exit 0
state=restored
for f in user.rules user6.rules; do
  # A new file renamed into place: a link at the path is replaced, never written through.
  if ! { cp -p -- "$run/ufw/$f" "$dir/$f.revert" && mv -f -- "$dir/$f.revert" "$dir/$f"; }; then
    rm -f -- "$dir/$f.revert"
    state=restoreFailed
  fi
done
if [ "$3" = true ]; then
  # On before: reloaded only once both files are back, so ufw never loads half of the new rules.
  [ "$state" != restored ] || { ufw --force enable && ufw reload; } || state=reloadFailed
else
  # Off before: off again, whatever the files hold, so the change can't keep anyone out (review of #318).
  ufw disable || { [ "$state" != restored ] || state=reloadFailed; }
fi
echo "The firewall's rules went back as they were before the change ($state)."
printf '%s\n' "$state" > "$run/guard.settled/reverted"
REVERT

# Both rule files are as the change set saw them: its delete commands name rules by number.
job_fw_verify() {
  job_begin verify
  [ "$(job_hash "$JOB_UFW/user.rules")" = "${JOB_UFW_HASH[0]}" ] &&
    [ "$(job_hash "$JOB_UFW/user6.rules")" = "${JOB_UFW_HASH[1]}" ] ||
    job_refuse changedSincePlan "ufw's rules changed on the server since these changes were made: nothing was changed."
  job_end verify
}

job_fw_arm() {
  case "$(job_root cat -- "$JOB_UFW/ufw.conf" 2>/dev/null | sed -n 's/^ENABLED=//p' | head -n 1)" in
    yes | '"yes"') JOB_FW_ACTIVE=true ;;
  esac
  mkdir -m 700 -- "$JOB_RUN/ufw"
  job_root cp -p -- "$JOB_UFW/user.rules" "$JOB_RUN/ufw/user.rules"
  job_root cp -p -- "$JOB_UFW/user6.rules" "$JOB_RUN/ufw/user6.rules"
  [ "$(job_hash "$JOB_RUN/ufw/user.rules")" = "${JOB_UFW_HASH[0]}" ] &&
    [ "$(job_hash "$JOB_RUN/ufw/user6.rules")" = "${JOB_UFW_HASH[1]}" ] ||
    job_refuse changedSincePlan "ufw's rules changed on the server as these changes started: nothing was changed."
  printf '%s\n' "$JOB_FW_REVERT" > "$JOB_RUN/revert.sh"
  job_guard_arm firewall "no rule was changed" "$JOB_FW_ACTIVE" "$JOB_UFW"
  job_say "Armed the timed revert: unless a new SSH connection reaches this server within $JOB_GUARD_SECONDS seconds, the firewall's rules go back."
}

# Operation <i>: a ufw argv, run only while the revert is armed and hasn't settled.
job_fw_command() { # <operation index>
  if ! $JOB_GUARD_ARMED; then
    job_say "No ufw command runs before the firewall's timed revert is armed."
    exit 1
  fi
  [ ! -e "$JOB_RUN/guard.settled" ] ||
    job_refuse firewallReverted "The firewall's timed revert ran before every rule was changed: the rules go back."
  job_command "$1"
}

job_fw_guard() {
  job_guard_wait firewallReverted "Waiting for a new SSH connection to reach this server." \
    "A new SSH connection reached this server: the firewall change stays." \
    "No new SSH connection reached this server in time, so the firewall's rules went back." \
    "The firewall's timed revert never ended, so the rules go back now."
}

# ── Timed reverts: what the firewall's and sshd's guards share ──────────────────────────────────────────────────
# revert.sh is written into the run folder and started as root in a session of its own, with JOB_GUARD_SECONDS and
# its kind's arguments. It writes its pid to revert.pid, sleeps, then makes the folder guard.settled before it
# changes anything, or finds that a confirm made the file of that name first and changes nothing.

job_guard_arm() { # <kind> <what is unchanged if it doesn't start> <revert.sh arguments…>
  local kind=$1 untouched=$2 pid=''
  shift 2
  JOB_GUARD_SINCE=$(date +%s)
  # Armed before the revert starts (review of #320): a TERM from here on, or a revert that never writes its pid, puts
  # things back through job_guard_restore_now, which settles the guard first, so a revert that starts late does nothing.
  JOB_GUARD_ARMED=true
  JOB_GUARD_KIND=$kind
  job_root setsid -f nohup bash "$JOB_RUN/revert.sh" "$JOB_RUN" "$JOB_GUARD_SECONDS" "$@" \
    </dev/null >>"$JOB_RUN/log" 2>&1
  for _ in $(seq 50); do [ -s "$JOB_RUN/revert.pid" ] && break; sleep 0.1; done
  pid=$(head -n 1 -- "$JOB_RUN/revert.pid" 2>/dev/null || true)
  if ! [[ "$pid" =~ ^[0-9]+$ ]]; then
    job_say "The timed revert didn't start, so $untouched."
    exit 1
  fi
  job_event "{\"type\":\"guard\",\"deadline\":$((JOB_GUARD_SINCE + JOB_GUARD_SECONDS)),\"seconds\":$JOB_GUARD_SECONDS,\"pid\":$pid}"
}

# The `guard` step: waits until a new connection from the core settles the change (guard.settled is a file), the
# revert fires (a folder of that name), or it never ends.
job_guard_wait() { # <reason> <waiting> <kept> <reverted> <never ended>
  local until=$((JOB_GUARD_SINCE + JOB_GUARD_SECONDS + 120))
  job_begin guard
  job_say "$2"
  while [ ! -f "$JOB_RUN/guard.settled" ]; do
    [ ! -e "$JOB_RUN/guard.settled/reverted" ] || job_refuse "$1" "$4"
    [ "$(date +%s)" -lt "$until" ] || job_refuse "$1" "$5"
    sleep 1
  done
  JOB_GUARD_ARMED=false
  job_say "$3"
  job_end guard
}

# Puts the change back now, as the timed revert would, unless a new connection already confirmed it; then reads how
# the revert went, this one's or the timed one's, which may be putting it back already.
job_guard_restore_now() {
  local state='' args=()
  JOB_GUARD_ARMED=false
  if [ "$JOB_GUARD_KIND" = firewall ]; then
    args=("$JOB_FW_ACTIVE" "$JOB_UFW")
  else
    args=(${JOB_SSHD_REVERT_ARGS[@]+"${JOB_SSHD_REVERT_ARGS[@]}"})
  fi
  job_begin revert
  job_root bash "$JOB_RUN/revert.sh" "$JOB_RUN" 0 ${args[@]+"${args[@]}"} </dev/null || true
  for _ in $(seq 120); do
    if [ -f "$JOB_RUN/guard.settled" ]; then
      job_say "A new SSH connection had already reached this server: the $JOB_GUARD_KIND change stays."
      JOB_STEP_NOW=''
      job_step revert skipped
      return 0
    fi
    if [ -e "$JOB_RUN/guard.settled/reverted" ]; then
      state=$(head -n 1 -- "$JOB_RUN/guard.settled/reverted")
      break
    fi
    sleep 0.5
  done
  case "$state" in
    restored | checkFailed | reloadFailed | restoreFailed) JOB_REVERT=$state ;;
    *) JOB_REVERT=restoreFailed ;;
  esac
  if [ "$JOB_REVERT" = restoreFailed ]; then JOB_REVERTED=false; else JOB_REVERTED=true; fi
  JOB_STEP_NOW=''
  if [ "$JOB_REVERT" = restored ]; then job_step revert ok 0; else job_step revert failed 1; fi
}

# ── sshd's lockout guard (deploy Phase 3 plan §3.5) ─────────────────────────────────────────────────────────────
# An sshd change set writes its files and checks them (`sshd -t`) as any change set does, then reads the settings
# sshd would give each login that stays (sshd -T -C), which must be the ones written: a Match block, or a file sshd
# reads first, would otherwise keep password login on, say. Before its reload it arms a revert: JOB_GUARD_SECONDS
# later the revert puts back every file the job backed up, removes the ones it added, checks sshd and reloads it.
# Only the core settles it the other way, once new SSH connections log in as every kept user (jobs/guard.ts). A
# failure or a cancel after arming puts the files back at once, the same way.

# revert.sh <run folder> <seconds> [<operation index> <path> <1: had a backup | 0: new>]…, as root.
IFS= read -r -d '' JOB_SSHD_REVERT <<'REVERT' || true
# sshd's timed revert, written by a change-set job.
set -u
run=$1
PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"
[ "$2" -eq 0 ] || printf '%s\n' "$$" > "$run/revert.pid"
sleep "$2"
mkdir -- "$run/guard.settled" 2>/dev/null || exit 0
shift 2
state=restored
while [ "$#" -ge 3 ]; do
  if [ "$3" = 1 ]; then
    cp -p --remove-destination -- "$run/backup/$1" "$2" || state=restoreFailed
  else
    rm -f -- "$2" || state=restoreFailed
  fi
  shift 3
done
# After a partial restore too: sshd then runs as near to its old settings as its files allow.
if sshd -t; then
  systemctl reload ssh || { [ "$state" != restored ] || state=reloadFailed; }
elif [ "$state" = restored ]; then
  state=checkFailed
fi
echo "sshd's files went back as they were before the change ($state)."
printf '%s\n' "$state" > "$run/guard.settled/reverted"
REVERT

# Whether sshd -T's answer has the line; older sshd prints `without-password` for `prohibit-password`. A here-string,
# not a pipe: under pipefail, grep stopping early would fail the pipe on a long answer (review of #320).
job_sshd_has() { # <sshd -T output> <keyword value>
  grep -qixF -- "$2" <<<"$1" && return 0
  [ "$2" = 'permitrootlogin prohibit-password' ] && grep -qixF -- 'permitrootlogin without-password' <<<"$1"
}

# The settings sshd would give each kept login, from where this session comes and the address and port it reached:
# every expected line must be there, Match blocks on any of them applied.
job_sshd_check() {
  local login out want
  for login in "${JOB_SSHD_LOGINS[@]}"; do
    out=$(job_root sshd -T -C "user=$login,host=$JOB_SSHD_CLIENT,addr=$JOB_SSHD_CLIENT,laddr=$JOB_SSHD_LADDR,lport=$JOB_SSHD_LPORT" 2>/dev/null) ||
      job_refuse sshdOverridden "sshd couldn't say which settings $login would get, so nothing was reloaded."
    for want in "${JOB_SSHD_EXPECT[@]}"; do
      job_sshd_has "$out" "$want" ||
        job_refuse sshdOverridden "sshd wouldn't use \"$want\" for $login (a Match block, or a file it reads first), so nothing was reloaded."
    done
  done
  job_say "sshd would use the new settings for ${JOB_SSHD_LOGINS[*]}."
}

# Arms sshd's revert with every file this job wrote, before the reload that makes them live.
job_sshd_arm() {
  local k i
  JOB_SSHD_REVERT_ARGS=()
  for ((k = 0; k < JOB_TOUCHED_COUNT; k++)); do
    i=${JOB_TOUCHED[$k]}
    if [ -n "${JOB_BEFORE_HASH[$i]}" ]; then
      JOB_SSHD_REVERT_ARGS+=("$i" "${JOB_PATH[$i]}" 1)
    else
      JOB_SSHD_REVERT_ARGS+=("$i" "${JOB_PATH[$i]}" 0)
    fi
  done
  printf '%s\n' "$JOB_SSHD_REVERT" > "$JOB_RUN/revert.sh"
  job_guard_arm sshd "sshd wasn't reloaded" "${JOB_SSHD_REVERT_ARGS[@]}"
  job_say "Armed the timed revert: unless new SSH sessions log in as ${JOB_SSHD_LOGINS[*]} within $JOB_GUARD_SECONDS seconds, sshd's files go back."
}

job_sshd_guard() {
  job_guard_wait sshReverted "Waiting for new SSH sessions to log in as ${JOB_SSHD_LOGINS[*]}." \
    "New SSH sessions logged in as ${JOB_SSHD_LOGINS[*]}: the sshd change stays." \
    "No new SSH session logged in as every kept user in time, so sshd's files went back." \
    "sshd's timed revert never ended, so its files go back now."
}

# ── Ending ───────────────────────────────────────────────────────────────────────────────────────────────────────

job_watchdog() {
  local sleeper
  trap 'kill "$sleeper" 2>/dev/null; exit 0' TERM
  sleep "$1" &
  sleeper=$!
  wait "$sleeper" || exit 0
  : > "$JOB_RUN/job.timeout"
  kill -TERM -- "-$$" 2>/dev/null || true
}

job_on_term() {
  JOB_INTERRUPTED=true
  if [ -e "$JOB_RUN/job.timeout" ]; then JOB_RESULT=timeout; else JOB_RESULT=cancelled; fi
  exit 143
}

job_finish() {
  local code=$? outcome
  set +e
  trap '' TERM INT HUP
  trap - EXIT
  [ -z "$JOB_WATCHDOG" ] || kill "$JOB_WATCHDOG" 2>/dev/null
  if $JOB_DONE && [ "$code" -eq 0 ]; then
    JOB_RESULT=ok
  elif ! $JOB_INTERRUPTED; then
    JOB_RESULT=failed
  fi
  if [ -n "$JOB_STEP_NOW" ]; then
    if $JOB_INTERRUPTED; then
      job_step "$JOB_STEP_NOW" cancelled
    else
      job_step "$JOB_STEP_NOW" failed "$code"
      JOB_FAILED_STEP=$JOB_STEP_NOW
      JOB_EXIT_CODE=$code
    fi
    JOB_STEP_NOW=''
  fi
  # An armed revert puts the files back itself, as it would have when it fired; otherwise the job restores them.
  if [ "$JOB_RESULT" != ok ] && $JOB_GUARD_ARMED; then
    job_guard_restore_now
  elif [ "$JOB_RESULT" != ok ] && [ "$JOB_TOUCHED_COUNT" -gt 0 ]; then
    job_revert
  fi
  [ "$JOB_RESULT" = ok ] || job_secrets_undo
  job_unlock
  outcome="{\"result\":\"$JOB_RESULT\",\"failedStep\":$(job_json_or_null "$JOB_FAILED_STEP"),\"exitCode\":${JOB_EXIT_CODE:-null},\"reverted\":$JOB_REVERTED,\"reason\":$(job_json_or_null "$JOB_REASON"),\"revert\":$(job_json_or_null "$JOB_REVERT")}"
  printf '%s\n' "$outcome" > "$JOB_STATUS.tmp" && mv -f -- "$JOB_STATUS.tmp" "$JOB_STATUS"
  job_event "{\"type\":\"job\",\"outcome\":$outcome}"
  exit "$code"
}

trap job_finish EXIT
trap job_on_term TERM INT HUP
printf '%s\n' "$$" > "$JOB_PID"
job_watchdog "$JOB_TIMEOUT_SECONDS" &
JOB_WATCHDOG=$!

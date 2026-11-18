# The stage library (deploy applet design §3.4): static text that script.ts appends after the values it sets. Nothing
# here is interpolated by the core. Every value arrives in a DEPLOY_* variable, shell-quoted by the builder, and is used
# only inside double quotes or as data passed to eval in a step's own bash (a recipe line is one step's text).
#
# The stage runs detached (setsid nohup bash) with its output appended to the run's log. Events are lines
# "\x1e<marker>\x1f<JSON>"; everything else is output of the step that is running. On exit it writes <stage>.status
# with the same JSON as its last event, and appends a line to history.jsonl when the run is over.

set -Eeuo pipefail
shopt -s nullglob

DEPLOY_RUN="$DEPLOY_META/runs/$DEPLOY_ID"
DEPLOY_SHARED="$DEPLOY_PATH/shared"
DEPLOY_CURRENT="$DEPLOY_PATH/current"
DEPLOY_RELEASE=''
DEPLOY_PREVIOUS=''
DEPLOY_PREVIOUS_ID=''
DEPLOY_WORKDIR="$DEPLOY_PATH"
DEPLOY_BIN=''
# The app's .env: shared/ for releases, the checkout itself for the script strategy. Only the mask reads it, here.
if [ "$DEPLOY_STAGE" = script ]; then DEPLOY_ENV_FILE="$DEPLOY_PATH/.env"; else DEPLOY_ENV_FILE="$DEPLOY_SHARED/.env"; fi
DEPLOY_PGID=$$

DEPLOY_STEP_NOW=''        # the step that is running, for the traps
DEPLOY_DONE=false         # the stage body reached its end
DEPLOY_INTERRUPTED=false  # TERM, INT or HUP arrived (a cancel or the watchdog)
DEPLOY_RESULT=failed
DEPLOY_FAILED_STEP=''
DEPLOY_EXIT_CODE=''
DEPLOY_REVERTED_TO=''
DEPLOY_LIVE=false
DEPLOY_LOCK_HELD=false    # this stage holds the server lock
DEPLOY_KEEP_LOCK=false    # a prepare or preswitch that succeeds keeps the lock for the stage after it
DEPLOY_NEW_RELEASE=''     # prepare: the release folder being built, removed unless the stage succeeds
DEPLOY_WATCHDOG=''

export DEPLOY_PATH DEPLOY_SHARED DEPLOY_CURRENT DEPLOY_RELEASE DEPLOY_PREVIOUS DEPLOY_COMMIT DEPLOY_BRANCH
export DEPLOY_ENVIRONMENT DEPLOY_ID DEPLOY_WORKDIR DEPLOY_BIN DEPLOY_MARKER DEPLOY_EVENT_MAX_BYTES

deploy_now() { date -u +%Y-%m-%dT%H:%M:%S.%3NZ; }

# A JSON string literal for any text: backslash, quote and the common escapes; other control characters are dropped.
deploy_json() {
  local s=${1//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\t'/\\t}
  s=${s//$'\r'/\\r}
  s=${s//$'\n'/\\n}
  s=$(printf '%s' "$s" | tr -d '\000-\010\013\014\016-\037')
  printf '"%s"' "$s"
}

# A value that is null when empty, else a JSON string; for values of known-safe characters (ids, SHAs, times).
deploy_json_or_null() { if [ -z "$1" ]; then printf 'null'; else printf '"%s"' "$1"; fi; }

deploy_event() { printf '\036%s\037%s\n' "$DEPLOY_MARKER" "$1"; }

deploy_step() { # <id> <state> [exit code]
  deploy_event "{\"type\":\"step\",\"id\":\"$1\",\"state\":\"$2\",\"at\":\"$(deploy_now)\",\"exitCode\":${3:-null}}"
}

deploy_begin() { DEPLOY_STEP_NOW=$1; deploy_step "$1" running; }

deploy_end() { DEPLOY_STEP_NOW=''; deploy_step "$1" ok 0; }

deploy_say() { printf '%s\n' "$*"; }

# Fails the running step with a message and an exit code (default 1).
deploy_fail() {
  local code=${2:-1}
  deploy_say "$1"
  exit "$code"
}

# The output mask (DEPLOY-14): mask.awk, with the values of secret-looking keys in shared/.env. The file is read here,
# on the server; its values never reach the log, the core or anything else.
deploy_mask() {
  if [ ! -f "$DEPLOY_ENV_FILE" ] || [ ! -r "$DEPLOY_ENV_FILE" ]; then
    cat
    return
  fi
  awk ${DEPLOY_AWK_FLAGS[@]+"${DEPLOY_AWK_FLAGS[@]}"} -v env="$DEPLOY_ENV_FILE" "$DEPLOY_MASK_PROGRAM"
}

# mawk (Ubuntu's and Debian's awk) reads a pipe in blocks unless it is interactive, which would hold a step's output
# back until the step ends; gawk and BSD awk pass lines on as they come and don't know the flag.
DEPLOY_AWK_FLAGS=()
case "$(awk -W version 2>&1 || true)" in *mawk*) DEPLOY_AWK_FLAGS=(-W interactive) ;; esac

# Runs one recipe line as its own step: a login shell (so PATH is the user's), in DEPLOY_WORKDIR, with the line as data
# that bash evaluates. Output goes through the mask.
deploy_run() { # <step id> <command line>
  local code
  deploy_begin "$1"
  set +e
  DEPLOY_STEP=$2 bash -lc '[ -z "${DEPLOY_BIN:-}" ] || PATH="$DEPLOY_BIN:$PATH"; cd -- "$DEPLOY_WORKDIR" && eval "$DEPLOY_STEP"' \
    </dev/null 2>&1 | deploy_mask
  code=${PIPESTATUS[0]}
  set -e
  [ "$code" -eq 0 ] || exit "$code"
  deploy_end "$1"
}

deploy_run_list() { # <list name> <command line>...
  local list=$1 n=0 line
  shift
  for line in "$@"; do
    n=$((n + 1))
    deploy_run "$list:$n" "$line"
  done
}

deploy_meta_field() { # <file> <key>: a string field of a JSON file this library wrote
  sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p" "$1" 2>/dev/null | head -n 1
}

# The release `current` points to, by id ('' when there is none).
deploy_current_id() {
  local target
  target=$(readlink -- "$DEPLOY_CURRENT" 2>/dev/null) || return 0
  case "$target" in releases/*) printf '%s' "${target#releases/}" ;; esac
}

deploy_set_previous() {
  DEPLOY_PREVIOUS_ID=$(deploy_current_id)
  if [ -n "$DEPLOY_PREVIOUS_ID" ]; then DEPLOY_PREVIOUS="$DEPLOY_PATH/releases/$DEPLOY_PREVIOUS_ID"; else DEPLOY_PREVIOUS=''; fi
  export DEPLOY_PREVIOUS
}

deploy_owner_json() { # <state>
  printf '{"deployId":"%s","by":%s,"state":"%s","pid":%s,"since":"%s","releaseId":%s}\n' \
    "$DEPLOY_ID" "$DEPLOY_BY_JSON" "$1" "$$" "$(deploy_now)" "$(deploy_json_or_null "${DEPLOY_RELEASE_ID:-}")"
}

deploy_write_owner() { # <state>
  deploy_owner_json "$1" > "$DEPLOY_META/lock/owner.json.tmp"
  mv -f -- "$DEPLOY_META/lock/owner.json.tmp" "$DEPLOY_META/lock/owner.json"
}

# Takes the server lock (DEPLOY-12): mkdir is atomic, so one deploy holds it from any machine. A prepared deploy left
# waiting for approval for 30 minutes is discarded first (its unfinished release removed). Anything else is `locked`.
# So is the other strategy's lock at the same path (DEPLOY_OTHER_META), which is never removed here: it is checked
# once this one is taken, and a deploy with the other strategy does the same, so the two never both go on.
deploy_lock() { # <owner state>
  local owner state since age release
  deploy_begin lock
  mkdir -p -- "$DEPLOY_META"
  if ! mkdir -- "$DEPLOY_META/lock" 2>/dev/null; then
    owner="$DEPLOY_META/lock/owner.json"
    state=$(deploy_meta_field "$owner" state)
    since=$(deploy_meta_field "$owner" since)
    age=$(( $(date -u +%s) - $(date -u -d "${since:-now}" +%s 2>/dev/null || date -u +%s) ))
    # A lock with no owner for over a minute was left by a stage killed between mkdir and writing owner.json.
    if [ -z "$(deploy_meta_field "$owner" deployId)" ] && [ -n "$(find "$DEPLOY_META/lock" -maxdepth 0 -mmin +1)" ]; then
      deploy_say "Removing a lock that has no owner."
    elif [ "$state" = prepared ] && [ "$age" -ge $((DEPLOY_ABANDONED_MINUTES * 60)) ]; then
      release=$(deploy_meta_field "$owner" releaseId)
      deploy_say "Discarding the deploy prepared $((age / 60)) minutes ago and never approved."
      deploy_remove_release "$release"
    else
      deploy_say "Another deploy holds the lock on this path: $(cat -- "$owner" 2>/dev/null || true)"
      DEPLOY_RESULT=locked
      exit 75
    fi
    rm -rf -- "$DEPLOY_META/lock"
    mkdir -- "$DEPLOY_META/lock"
  fi
  # Held from here, so deploy_finish frees it if the other strategy's lock stops this deploy.
  DEPLOY_LOCK_HELD=true
  if [ -e "$DEPLOY_OTHER_META/lock" ]; then
    deploy_say "A deploy with the other strategy, or from an earlier version, holds the lock on this path in" \
      "$DEPLOY_OTHER_META/lock: $(cat -- "$DEPLOY_OTHER_META/lock/owner.json" 2>/dev/null || true)"
    DEPLOY_RESULT=locked
    exit 75
  fi
  deploy_write_owner "$1"
  deploy_end lock
}

# Activate, preswitch and switch continue a prepared deploy: the lock must still be its own. A switch goes on only from
# its own preswitch (review of #279): the lock still `activating`, and the preswitch's status ok on this server. Both are
# checked before the lock is taken over, so a refused stage leaves it as it was.
deploy_resume_lock() {
  local owner="$DEPLOY_META/lock/owner.json"
  if [ "$(deploy_meta_field "$owner" deployId)" != "$DEPLOY_ID" ]; then
    deploy_say "This deploy no longer holds the lock on this path."
    DEPLOY_RESULT=locked
    exit 75
  fi
  if [ "$DEPLOY_STAGE" = switch ] && { [ "$(deploy_meta_field "$owner" state)" != activating ] ||
    ! grep -qF -- '"result":"ok"' "$DEPLOY_RUN/preswitch.status" 2>/dev/null; }; then
    deploy_fail "This deploy's preswitch did not end on this server, so nothing switched."
  fi
  DEPLOY_LOCK_HELD=true
  deploy_write_owner activating
}

deploy_unlock() {
  deploy_begin unlock
  rm -rf -- "$DEPLOY_META/lock"
  DEPLOY_LOCK_HELD=false
  deploy_end unlock
}

# Removes a release folder and its metadata, never the live one, and only names that look like release ids.
deploy_remove_release() { # <release id>
  [ -n "$1" ] || return 0
  [[ "$1" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{7,40}$ ]] || return 0
  [ "$1" != "$(deploy_current_id)" ] || return 0
  rm -rf -- "$DEPLOY_PATH/releases/$1" "$DEPLOY_META/releases/$1.json" "$DEPLOY_META/env/$1.keys"
}

deploy_git() { git --git-dir="$DEPLOY_META/repo" "$@"; }

# One commit as JSON. The subject goes last, so a stray \x1f in it can't shift the other fields; it's cut to the
# contract's 1000 characters, the author to 256, and deploy_json drops control characters.
deploy_commit_line_json() { # <sha>\x1f<committer date>\x1f<author>\x1f<subject>
  local sha at author subject
  IFS=$'\037' read -r sha at author subject <<< "$1"
  subject=${subject//$'\037'/ }
  printf '{"sha":"%s","subject":%s,"author":%s,"at":"%s"}' "$sha" "$(deploy_json "${subject:0:1000}")" \
    "$(deploy_json "${author:0:256}")" "$at"
}

DEPLOY_COMMIT_FORMAT='%H%x1f%cI%x1f%an%x1f%s'

# The mirror holds branches and tags only: never a code host's other refs (GitHub's refs/pull/*), whose commits
# nobody merged. An older mirror's refspecs and stray refs are reset on every fetch.
deploy_mirror() {
  local repo="$DEPLOY_META/repo" ref
  [ -d "$repo" ] || git init -q --bare -- "$repo"
  deploy_git config remote.origin.url "$DEPLOY_REPOSITORY"
  deploy_git config --unset-all remote.origin.mirror 2>/dev/null || true
  deploy_git config --replace-all remote.origin.fetch '+refs/heads/*:refs/heads/*'
  deploy_git config --add remote.origin.fetch '+refs/tags/*:refs/tags/*'
  deploy_git fetch --prune --no-tags origin
  deploy_git for-each-ref --format='%(refname)' | while IFS= read -r ref; do
    case "$ref" in refs/heads/* | refs/tags/*) ;; *) deploy_git update-ref -d "$ref" ;; esac
  done
}

# A deploy ref names a branch, a tag (short or under refs/heads/ or refs/tags/), or a full SHA that a branch or tag
# contains. Anything else is refused, whatever objects the mirror still holds.
deploy_resolve_ref() { # <ref>: prints the commit's SHA
  local ref=$1 prefix
  if [[ "$ref" =~ ^[0-9a-f]{40}([0-9a-f]{24})?$ ]]; then
    deploy_git cat-file -e "$ref^{commit}" 2>/dev/null || return 1
    [ -n "$(deploy_git for-each-ref --count=1 --contains "$ref" --format='%(refname)' refs/heads refs/tags)" ] || return 1
    printf '%s\n' "$ref"
    return 0
  fi
  case "$ref" in
    refs/heads/* | refs/tags/*) deploy_git rev-parse --verify --quiet "$ref^{commit}"; return ;;
    refs/*) return 1 ;;
  esac
  for prefix in refs/heads/ refs/tags/; do
    deploy_git rev-parse --verify --quiet "$prefix$ref^{commit}" && return 0
  done
  return 1
}

# Updates the mirror, resolves the ref, and reports the commits since the live release (at most 50).
deploy_fetch() {
  local previous_sha='' range='' total=0 list='' first=true line
  deploy_begin fetch
  export GIT_TERMINAL_PROMPT=0
  # The server's own deploy key once {applet.deploy} made one (deploy Phase 2 plan §3.6): only that key, never a prompt.
  if [ -f "$DEPLOY_META/deploy_key" ]; then
    export GIT_SSH_COMMAND=$DEPLOY_KEY_SSH
  else
    export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}"
  fi
  deploy_mirror
  DEPLOY_COMMIT=$(deploy_resolve_ref "$DEPLOY_REF") ||
    deploy_fail "No branch, tag or commit named $DEPLOY_REF in the repository's branches and tags."
  export DEPLOY_COMMIT
  deploy_set_previous
  if [ -n "$DEPLOY_PREVIOUS_ID" ]; then
    previous_sha=$(deploy_meta_field "$DEPLOY_META/releases/$DEPLOY_PREVIOUS_ID.json" sha)
    [ -n "$previous_sha" ] || previous_sha=$(deploy_git rev-parse --verify --quiet "${DEPLOY_PREVIOUS_ID##*-}^{commit}" || true)
  fi
  if [ -n "$previous_sha" ] && deploy_git cat-file -e "$previous_sha^{commit}" 2>/dev/null; then
    range="$previous_sha..$DEPLOY_COMMIT"
    total=$(deploy_git rev-list --count "$range" --)
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      $first || list="$list,"
      first=false
      list="$list$(deploy_commit_line_json "$line")"
    done < <(deploy_git log -n 50 --format="$DEPLOY_COMMIT_FORMAT" "$range" --)
  fi
  line=$(deploy_git log -1 --format="$DEPLOY_COMMIT_FORMAT" "$DEPLOY_COMMIT" --)
  deploy_event "{\"type\":\"commits\",\"commit\":$(deploy_commit_line_json "$line"),\"commits\":[$list],\"more\":$(( total > 50 ? total - 50 : 0 ))}"
  deploy_end fetch
}

deploy_release_meta() { # <prepared at> <activated at or ''> <migrations ran>
  printf '{"releaseId":"%s","sha":"%s",%s,"preparedAt":"%s","activatedAt":%s,"migrationsRan":%s}\n' \
    "$DEPLOY_RELEASE_ID" "$DEPLOY_COMMIT" "$DEPLOY_META_HEAD" "$1" "$(deploy_json_or_null "$2")" "$3"
}

# A new release folder named by UTC time and short SHA, which the exit trap removes unless the stage succeeds.
deploy_new_release() {
  local tries=0
  mkdir -p -- "$DEPLOY_PATH/releases" "$DEPLOY_SHARED" "$DEPLOY_META/releases"
  while :; do
    DEPLOY_RELEASE_ID="$(date -u +%Y%m%d-%H%M%S)-${DEPLOY_COMMIT:0:7}"
    mkdir -- "$DEPLOY_PATH/releases/$DEPLOY_RELEASE_ID" 2>/dev/null && break
    tries=$((tries + 1))
    [ "$tries" -lt 5 ] || deploy_fail "Could not create a release folder in $DEPLOY_PATH/releases."
    sleep 1
  done
  DEPLOY_NEW_RELEASE=$DEPLOY_RELEASE_ID
  DEPLOY_RELEASE="$DEPLOY_PATH/releases/$DEPLOY_RELEASE_ID"
  DEPLOY_WORKDIR=$DEPLOY_RELEASE
  export DEPLOY_RELEASE DEPLOY_WORKDIR
}

# The new release's metadata and the lock's, and its `release` event.
deploy_record_release() {
  deploy_release_meta "$(deploy_now)" '' 0 > "$DEPLOY_META/releases/$DEPLOY_RELEASE_ID.json"
  deploy_write_owner preparing
  deploy_event "{\"type\":\"release\",\"releaseId\":\"$DEPLOY_RELEASE_ID\",\"sha\":\"$DEPLOY_COMMIT\",\"previousReleaseId\":$(deploy_json_or_null "$DEPLOY_PREVIOUS_ID")}"
}

# The commit's files and no .git (export-ignore doesn't apply).
deploy_checkout() {
  deploy_begin checkout
  deploy_new_release
  GIT_INDEX_FILE="$DEPLOY_RUN/index" deploy_git --work-tree="$DEPLOY_RELEASE" checkout --force "$DEPLOY_COMMIT" -- .
  rm -f -- "$DEPLOY_RUN/index"
  deploy_record_release
  deploy_end checkout
}

# The upload source (deploy Phase 2 plan PR 18): instead of fetch and checkout, the archive of the commit that the core
# streamed into the run folder (release.tar). It must be exactly the bytes the core counted and checked, by size and
# SHA-256, and no member may be absolute or climb out with `..`: the core checked every header, and this is the
# server's own check of what arrived. tar unpacks it into the new release only, as this user and with this user's
# umask; it writes through no link (GNU tar and bsdtar refuse to by default) and, with GNU tar, changes no folder that
# exists. The archive goes once unpacked, and the exit trap removes it whatever happens. The commits the core listed
# and the archive's size are reported, as a fetch reports its commits.
deploy_unpack() {
  local archive="$DEPLOY_RUN/release.tar" names name flags=(--no-same-owner --no-same-permissions)
  deploy_begin upload
  { [ -f "$archive" ] && [ ! -L "$archive" ]; } || deploy_fail "The uploaded release is missing from the run folder."
  if [ "$(wc -c < "$archive" | tr -d ' ')" != "$DEPLOY_UPLOAD_BYTES" ] ||
    [ "$(sha256sum -- "$archive" | cut -d ' ' -f 1)" != "$DEPLOY_UPLOAD_SHA256" ]; then
    deploy_fail "The uploaded release is not the one this machine sent."
  fi
  names=$(tar -tPf "$archive") || deploy_fail "The uploaded release is not a tar archive."
  while IFS= read -r name; do
    case "/$name/" in
      //* | */../* | */./*) deploy_fail "The uploaded release has a member outside the release: $name" ;;
    esac
  done <<< "$names"
  deploy_set_previous
  deploy_new_release
  case "$(tar --version 2>/dev/null || true)" in *'GNU tar'*) flags+=(--no-overwrite-dir) ;; esac
  tar -x "${flags[@]}" -f "$archive" -C "$DEPLOY_RELEASE"
  rm -f -- "$archive"
  deploy_event "$DEPLOY_UPLOAD_COMMITS"
  deploy_event "{\"type\":\"upload\",\"bytes\":$DEPLOY_UPLOAD_BYTES}"
  deploy_record_release
  deploy_end upload
}

# Links each shared path into the release, seeding shared/ from the release the first time. With recipe.php, a `php`
# link to that version goes first on PATH.
deploy_shared() {
  local path source target
  deploy_begin shared
  for path in ${DEPLOY_SHARED_PATHS[@]+"${DEPLOY_SHARED_PATHS[@]}"}; do
    source="$DEPLOY_SHARED/$path"
    target="$DEPLOY_RELEASE/$path"
    if [ ! -e "$source" ] && [ ! -L "$source" ]; then
      if [ -e "$target" ]; then
        mkdir -p -- "$(dirname -- "$source")"
        cp -a -- "$target" "$source"
        deploy_say "Created shared/$path from the release."
      else
        deploy_fail "shared/$path is missing, and the release has no $path to start it from."
      fi
    fi
    rm -rf -- "$target"
    mkdir -p -- "$(dirname -- "$target")"
    ln -s -- "$source" "$target"
  done
  deploy_link_php
  deploy_end shared
}

deploy_link_php() {
  local binary
  [ -n "$DEPLOY_PHP" ] || return 0
  binary=$(command -v "php$DEPLOY_PHP" || true)
  [ -n "$binary" ] || deploy_fail "php$DEPLOY_PHP is not installed on this server."
  mkdir -p -- "$DEPLOY_META/bin"
  ln -sfn -- "$binary" "$DEPLOY_META/bin/php"
  DEPLOY_BIN="$DEPLOY_META/bin"
  export DEPLOY_BIN
}

# The bundled helper, piped to php in the release: it prints one `migrations` event.
# The migration preview's helper (§3.5), piped to its runtime in the release: php for Laravel's and Doctrine's, node for
# Prisma's, ruby for Rails'. It prints one `migrations` event.
deploy_pretend_run() {
  DEPLOY_PRETEND_RUNTIME=$DEPLOY_PRETEND_RUNTIME bash -lc '[ -z "${DEPLOY_BIN:-}" ] || PATH="$DEPLOY_BIN:$PATH"
    cd -- "$DEPLOY_WORKDIR" || exit 1
    case $DEPLOY_PRETEND_RUNTIME in
      php) exec php -d display_errors=stderr -- "$DEPLOY_MARKER" "$DEPLOY_EVENT_MAX_BYTES" ;;
      node) exec node --input-type=module - "$DEPLOY_MARKER" "$DEPLOY_EVENT_MAX_BYTES" ;;
      ruby) exec ruby - "$DEPLOY_MARKER" "$DEPLOY_EVENT_MAX_BYTES" ;;
    esac
    exit 127' < "$DEPLOY_RUN/pretend"
}

# The migration preview (§3.5). A preview that fails still lets the deploy go on: the plan says so.
deploy_pretend() {
  local code
  deploy_begin pretend
  set +e
  deploy_pretend_run 2>&1 | deploy_mask
  code=${PIPESTATUS[0]}
  set -e
  if [ "$code" -ne 0 ]; then
    deploy_event "{\"type\":\"migrations\",\"driver\":null,\"pending\":[],\"tableMissing\":false,\"error\":\"The migration preview exited with $code.\"}"
  fi
  deploy_end pretend
}

# Push-to-deploy (review of #411): how many migrations are pending, for the release's metadata, by the helper's event
# (its pending entries, each an object starting with "name"; a JSON string can't hold that unescaped). The event stays
# in the run folder, never in the CI's log, and a helper that fails leaves the count at 0.
deploy_count_pending() {
  local out="$DEPLOY_RUN/pending"
  if deploy_pretend_run > "$out" 2>/dev/null; then
    DEPLOY_MIGRATION_COUNT=$(awk '{ n += gsub(/\{"name":"/, "") } END { print n + 0 }' "$out")
  fi
  rm -f -- "$out"
}

# One atomic rename (§3.4): `current` never points nowhere.
deploy_switch_to() { # <release id>
  ln -sfn -- "releases/$1" "$DEPLOY_PATH/.current.tmp"
  mv -fT -- "$DEPLOY_PATH/.current.tmp" "$DEPLOY_CURRENT"
}

deploy_switch() {
  local meta="$DEPLOY_META/releases/$DEPLOY_RELEASE_ID.json" prepared
  deploy_begin switch
  [ -d "$DEPLOY_PATH/releases/$DEPLOY_RELEASE_ID" ] || deploy_fail "Release $DEPLOY_RELEASE_ID is not on this server."
  deploy_switch_to "$DEPLOY_RELEASE_ID"
  DEPLOY_LIVE=true
  if { [ "$DEPLOY_STAGE" = activate ] || [ "$DEPLOY_STAGE" = switch ] || [ "$DEPLOY_STAGE" = ci ]; } && [ -f "$meta" ]; then
    prepared=$(deploy_meta_field "$meta" preparedAt)
    deploy_release_meta "$prepared" "$(deploy_now)" "$DEPLOY_MIGRATION_COUNT" > "$meta.tmp" && mv -f -- "$meta.tmp" "$meta"
  fi
  deploy_end switch
}

# Checks this server's own web server for the health URL (curl --resolve to 127.0.0.1), every 2 s until the timeout.
# On failure `current` goes back to the previous release and the after-switch lines run again there.
deploy_health() {
  local deadline status line
  [ -n "$DEPLOY_HEALTH_URL" ] || return 0
  deploy_begin health
  deadline=$(( $(date +%s) + DEPLOY_HEALTH_TIMEOUT ))
  while :; do
    status=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$DEPLOY_HEALTH_RESOLVE" -- "$DEPLOY_HEALTH_URL" 2>/dev/null || true)
    [ "$status" = "$DEPLOY_HEALTH_EXPECT" ] && break
    if [ "$(date +%s)" -ge "$deadline" ]; then
      deploy_say "The health check answered ${status:-nothing} instead of $DEPLOY_HEALTH_EXPECT."
      if [ -n "$DEPLOY_PREVIOUS_ID" ] && [ -d "$DEPLOY_PATH/releases/$DEPLOY_PREVIOUS_ID" ]; then
        deploy_switch_to "$DEPLOY_PREVIOUS_ID"
        DEPLOY_LIVE=false
        DEPLOY_REVERTED_TO=$DEPLOY_PREVIOUS_ID
        deploy_say "Switched back to $DEPLOY_PREVIOUS_ID."
        DEPLOY_RELEASE=$DEPLOY_PREVIOUS
        DEPLOY_WORKDIR=$DEPLOY_PREVIOUS
        export DEPLOY_RELEASE DEPLOY_WORKDIR
        for line in ${DEPLOY_AFTER_SWITCH[@]+"${DEPLOY_AFTER_SWITCH[@]}"}; do
          DEPLOY_STEP=$line bash -lc '[ -z "${DEPLOY_BIN:-}" ] || PATH="$DEPLOY_BIN:$PATH"; cd -- "$DEPLOY_WORKDIR" && eval "$DEPLOY_STEP"' \
            </dev/null 2>&1 | deploy_mask || deploy_say "An after-switch line failed on the previous release."
        done
      fi
      exit 1
    fi
    sleep 2
  done
  deploy_end health
}

# Each key's salted hash, for lines "<name>\t<value>" from env-keys.awk: "<name>\t<sha256(salt NUL value)>". The values
# go only to sha256sum's stdin (printf is a builtin, so no process list shows them).
deploy_env_hash() { # <salt>
  local name value
  while IFS=$'\t' read -r name value; do
    printf '%s\t%s\n' "$name" "$(printf '%s\0%s' "$1" "$value" | sha256sum | cut -c 1-64)"
  done
}

# The .env keys as this release goes live (deploy Phase 2 plan §3.6), for deploy.env.changedSince: env/<release>.keys,
# mode 600, one salted hash per key. The salt is 32 random bytes made on first use, kept on this server. A deploy
# without the snapshot only has nothing to compare with later, so this never fails the stage. The parser's errors could
# quote the line it failed on, so they go nowhere.
deploy_env_snapshot() {
  local keys="$DEPLOY_META/env/$DEPLOY_RELEASE_ID.keys" salt
  [ -f "$DEPLOY_ENV_FILE" ] && [ -r "$DEPLOY_ENV_FILE" ] || return 0
  (
    umask 077
    mkdir -p -- "$DEPLOY_META/env" &&
      if [ ! -s "$DEPLOY_META/salt" ]; then
        head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$DEPLOY_META/salt.$$" &&
          mv -n -- "$DEPLOY_META/salt.$$" "$DEPLOY_META/salt"
        rm -f -- "$DEPLOY_META/salt.$$"
      fi &&
      salt=$(cat -- "$DEPLOY_META/salt") &&
      awk -v mode=values -v env="$DEPLOY_ENV_FILE" "$DEPLOY_ENV_KEYS_PROGRAM" </dev/null 2>/dev/null | deploy_env_hash "$salt" > "$keys.tmp" &&
      mv -f -- "$keys.tmp" "$keys"
  ) || deploy_say "Could not record the .env keys of release $DEPLOY_RELEASE_ID."
}

# Keeps the newest keepReleases releases, never the live one or the one before it; and the 20 newest run folders.
deploy_prune() {
  local current kept=0 name runs=0
  deploy_begin prune
  current=$(deploy_current_id)
  for name in $(ls -1 -- "$DEPLOY_PATH/releases" | sort -r); do
    [[ "$name" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{7,40}$ ]] || continue
    if [ "$name" = "$current" ] || [ "$name" = "$DEPLOY_PREVIOUS_ID" ]; then continue; fi
    kept=$((kept + 1))
    # current and the previous release count towards keepReleases too.
    if [ "$kept" -gt $((DEPLOY_KEEP_RELEASES - 2)) ]; then
      deploy_say "Removing release $name."
      rm -rf -- "$DEPLOY_PATH/releases/$name" "$DEPLOY_META/releases/$name.json" "$DEPLOY_META/env/$name.keys"
    fi
  done
  for name in $(ls -1t -- "$DEPLOY_META/runs"); do
    runs=$((runs + 1))
    [ "$runs" -le "$DEPLOY_RUNS_KEPT" ] || [ "$name" = "$DEPLOY_ID" ] || rm -rf -- "$DEPLOY_META/runs/$name"
  done
  deploy_end prune
}

deploy_watchdog() {
  local sleeper
  trap 'kill "$sleeper" 2>/dev/null; exit 0' TERM
  sleep "$1" &
  sleeper=$!
  wait "$sleeper" || exit 0
  : > "$DEPLOY_RUN/$DEPLOY_STAGE.timeout"
  kill -TERM -- "-$DEPLOY_PGID" 2>/dev/null || true
}

deploy_on_term() {
  DEPLOY_INTERRUPTED=true
  if [ -e "$DEPLOY_RUN/$DEPLOY_STAGE.timeout" ]; then DEPLOY_RESULT=timeout; else DEPLOY_RESULT=cancelled; fi
  exit 143
}

deploy_history_outcome() {
  case "$DEPLOY_RESULT" in ok) printf succeeded ;; cancelled) printf cancelled ;; *) printf failed ;; esac
}

deploy_finish() {
  local code=$? outcome continues=false
  set +e
  trap - ERR TERM INT HUP EXIT
  [ -z "$DEPLOY_WATCHDOG" ] || kill "$DEPLOY_WATCHDOG" 2>/dev/null
  if $DEPLOY_DONE && [ "$code" -eq 0 ]; then
    DEPLOY_RESULT=ok
  elif ! $DEPLOY_INTERRUPTED && [ "$DEPLOY_RESULT" != locked ]; then
    DEPLOY_RESULT=failed
  fi
  if [ -n "$DEPLOY_STEP_NOW" ]; then
    if $DEPLOY_INTERRUPTED; then
      deploy_step "$DEPLOY_STEP_NOW" cancelled
    else
      deploy_step "$DEPLOY_STEP_NOW" failed "$code"
      DEPLOY_FAILED_STEP=$DEPLOY_STEP_NOW
      DEPLOY_EXIT_CODE=$code
    fi
  fi
  # Prepare changes nothing live: whatever stopped it, its release folder goes.
  if [ "$DEPLOY_RESULT" != ok ] && [ -n "$DEPLOY_NEW_RELEASE" ]; then deploy_remove_release "$DEPLOY_NEW_RELEASE"; fi
  # An uploaded release's archive never stays in the run folder (deploy Phase 2 plan PR 18).
  rm -f -- "$DEPLOY_RUN/release.tar"
  # A prepare or preswitch that succeeded hands its lock to the next stage: the run goes on.
  if [ "$DEPLOY_RESULT" = ok ] && $DEPLOY_KEEP_LOCK; then continues=true; fi
  if $DEPLOY_LOCK_HELD; then
    # A prepared deploy waits for approval, and a preswitch, still `activating`, for its switch stage: `since` says when
    # the wait began.
    if $continues; then
      if [ "$DEPLOY_STAGE" = prepare ]; then deploy_write_owner prepared; else deploy_write_owner activating; fi
    else
      rm -rf -- "$DEPLOY_META/lock"
    fi
  fi
  outcome="{\"result\":\"$DEPLOY_RESULT\",\"failedStep\":$(deploy_json_or_null "$DEPLOY_FAILED_STEP"),\"exitCode\":${DEPLOY_EXIT_CODE:-null},\"revertedTo\":$(deploy_json_or_null "$DEPLOY_REVERTED_TO"),\"live\":$DEPLOY_LIVE}"
  # The run is over unless it goes on in the next stage, or another deploy held the lock (nothing ran).
  if [ "$DEPLOY_RESULT" != locked ] && ! $continues; then
    printf '{%s,"releaseId":%s,"sha":%s,"finishedAt":"%s","outcome":"%s"}\n' "$DEPLOY_HISTORY_HEAD" \
      "$(deploy_json_or_null "${DEPLOY_RELEASE_ID:-}")" "$(deploy_json_or_null "${DEPLOY_COMMIT:-}")" "$(deploy_now)" \
      "$(deploy_history_outcome)" >> "$DEPLOY_META/history.jsonl"
  fi
  printf '%s\n' "$outcome" > "$DEPLOY_RUN/$DEPLOY_STAGE.status.tmp" && mv -f -- "$DEPLOY_RUN/$DEPLOY_STAGE.status.tmp" "$DEPLOY_RUN/$DEPLOY_STAGE.status"
  deploy_event "{\"type\":\"stage\",\"outcome\":$outcome}"
  exit "$code"
}

trap deploy_finish EXIT
trap deploy_on_term TERM INT HUP
mkdir -p -- "$DEPLOY_RUN"
chmod 700 "$DEPLOY_META" "$DEPLOY_RUN" # absolute paths: no -- needed, and BSD chmod would take it as a file
printf '%s\n' "$$" > "$DEPLOY_RUN/$DEPLOY_STAGE.pid"
deploy_watchdog "$((DEPLOY_TIMEOUT_MINUTES * 60))" &
DEPLOY_WATCHDOG=$!

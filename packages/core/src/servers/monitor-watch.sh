#!/bin/bash
# The monitor watcher (monitor applet design §4.10, MON-35–MON-37): checks this Server every 5 minutes while the app is
# closed, as the monitor login, never root, from the approved config its first argument names. It reads, keeps what
# it found in its state folder, and tells the channels that are on; it never applies, restarts or reboots anything.
#
# Its checks are a subset of the app's rules, judged alike so the two never alert twice for one thing: serviceDown (a
# configured unit not running in 2 checks in a row), disk (a mount or its inodes at the rule's percentage), kernel (the
# Server asks for a reboot), securityUpdates (a security update waiting longer than the rule's days; apt's simulation
# once a day), certificate (a name nginx serves whose certificate expires within the rule's days; once a day) and
# siteDown (a site check, asked on the Server as the app asks it, not answered as expected in 2 runs in a row).
#
# State ($STATE_DIRECTORY, 0755, its files 0644: facts only, which the app reads whichever login it uses):
#   samples.tsv   <epoch> TAB <metric> TAB <series> TAB <value>, 7 days, at most 20 MiB
#   alerts.tsv    <rule> TAB <subject> TAB <severity> TAB firing|resolved TAB <fired> TAB <sent> TAB <via> TAB <size>
#                 TAB <clear checks> TAB <changed> TAB <title>: what fired, and when and how it was sent
#   last-run      when it last ran
# The channels ($CREDENTIALS_DIRECTORY/channels: `webhook <url>`, `email <address>`) come from a file only root reads,
# which systemd hands it; their values never reach its output, its state or the journal. A message carries the
# Server's name, the rule, the severity, counts and names (units, mounts, packages, certificate names): never a log
# line. At most `perhour` go out an hour; the rest fold into one message an hour.
#
# MONITOR_WATCH_ROOT and MONITOR_WATCH_NOW exist for the tests: the unit sets neither.

set -u
IFS=$' \t\n'
export LC_ALL=C
umask 022

ROOT=${MONITOR_WATCH_ROOT:-}
CONF=${1:-}
STATE=${STATE_DIRECTORY:-}
CREDS=${CREDENTIALS_DIRECTORY:-}
if [ -z "$CONF" ] || [ ! -r "$CONF" ] || [ -z "$STATE" ] || [ ! -d "$STATE" ]; then
  echo 'monitor-watch: no config or state folder' >&2
  exit 1
fi
NOW=${MONITOR_WATCH_NOW:-$(date +%s)}
[[ $NOW =~ ^[0-9]{1,12}$ ]] || exit 1
DAY=86400
SENDMAIL=$ROOT/usr/sbin/sendmail
NUM_RE='^[0-9]{1,15}(\.[0-9]{1,6})?$'
UNIT_RE='^[A-Za-z0-9:_.\\@][A-Za-z0-9:_.\\@-]{0,239}\.(service|timer|socket|target|mount|path)$'
URL_RE='^https://[^[:space:]"\\]+$'
MAIL_RE="^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9.-]{1,253}\$"
HOST_RE='^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$'
PKG_RE='^[a-z0-9][a-z0-9+.-]{0,99}$'
SITE_NAME_RE='^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$'
SITE_PATH_RE='^/[A-Za-z0-9._~/-]{0,255}$'

# t <seconds> <command…>: cut off where coreutils' timeout is there.
t() {
  local seconds=$1
  shift
  if command -v timeout >/dev/null 2>&1; then timeout "$seconds" "$@"; else "$@"; fi
}
# stale <stamp file>: the stamp is missing, or a day old.
stale() {
  local at
  at=$(head -c 16 "$1" 2>/dev/null | tr -cd 0-9)
  [ -z "$at" ] || [ $((NOW - at)) -ge $DAY ]
}
plural() { if [ "$1" = 1 ]; then printf '1 %s' "$2"; else printf '%s %ss' "$1" "$2"; fi; }

# ── The config ──────────────────────────────────────────────────────────────────────────────────────────────────
PERHOUR=6
WEBHOOK=''
EMAIL=0
UNITS=()
SITE_NAME=()
SITE_PATH=()
SITE_TLS=()
SITE_PORT=()
SITE_EXPECT=()
while IFS=$'\t' read -r k a b c d e _; do
  case $k in
    perhour) if [[ $a =~ ^[0-9]{1,2}$ ]]; then PERHOUR=$a; fi ;;
    webhook) case $a in json | slack | discord | ntfy) WEBHOOK=$a ;; esac ;;
    email) if [ "$a" = on ]; then EMAIL=1; fi ;;
    rule)
      if [[ $a =~ ^[A-Za-z]{1,32}$ && $b =~ ^[A-Za-z][A-Za-z0-9]{0,31}$ && $c =~ ^(true|false|[0-9]{1,6})$ ]]; then
        printf -v "R_${a}_$b" '%s' "$c"
      fi
      ;;
    unit) if [[ $a =~ $UNIT_RE ]] && [ "${#UNITS[@]}" -lt 100 ]; then UNITS+=("$a"); fi ;;
    site)
      if [[ $a =~ $SITE_NAME_RE && $b =~ $SITE_PATH_RE && $c =~ ^[01]$ && $d =~ ^[0-9]{1,5}$ && $e =~ ^([0-9]{3}|-)$ ]] &&
        [ "${#SITE_NAME[@]}" -lt 40 ]; then
        case "$b/" in
          */../* | */./*) ;;
          *)
            SITE_NAME+=("$a")
            SITE_PATH+=("$b")
            SITE_TLS+=("$c")
            SITE_PORT+=("$d")
            SITE_EXPECT+=("$e")
            ;;
        esac
      fi
      ;;
  esac
done <"$CONF"
# rule <id> <field> <default>; on <id>: the rule is switched on.
rule() {
  local name="R_$1_$2"
  printf '%s' "${!name:-$3}"
}
on() { [ "$(rule "$1" enabled false)" = true ]; }

HOOK_URL=''
MAIL_TO=''
if [ -n "$CREDS" ] && [ -r "$CREDS/channels" ]; then
  while IFS=$'\t' read -r k v _; do
    case $k in
      webhook) if [ "${#v}" -le 2048 ] && [[ $v =~ $URL_RE ]]; then HOOK_URL=$v; fi ;;
      email) if [ "${#v}" -le 254 ] && [[ $v =~ $MAIL_RE ]]; then MAIL_TO=$v; fi ;;
    esac
  done <"$CREDS/channels"
fi

HOST=$(hostname 2>/dev/null | head -n 1)
[[ $HOST =~ ^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$ ]] || HOST=server

# ── Samples ─────────────────────────────────────────────────────────────────────────────────────────────────────
SAMPLES=$STATE/samples.tsv
NEW_SAMPLES=''
sample() {
  if [[ $3 =~ $NUM_RE ]]; then NEW_SAMPLES+="$NOW"$'\t'"$1"$'\t'"$2"$'\t'"$3"$'\n'; fi
}

read -r load1 _ 2>/dev/null <"$ROOT/proc/loadavg" && sample load.1 '' "$load1"
sample mem.used '' "$(awk '/^MemTotal:/ { t = $2 } /^MemAvailable:/ { a = $2 }
  END { if (t > 0) printf "%.1f", (t - a) * 100 / t }' "$ROOT/proc/meminfo" 2>/dev/null)"
cpu=$(awk '$1 == "cpu" { b = $2 + $3 + $4 + $7 + $8 + $9; print b, b + $5 + $6; exit }' "$ROOT/proc/stat" 2>/dev/null)
if [[ $cpu =~ ^[0-9]+\ [0-9]+$ ]]; then
  before=$(head -c 64 "$STATE/cpu" 2>/dev/null)
  if [[ $before =~ ^[0-9]+\ [0-9]+$ ]]; then
    sample cpu.busy '' "$(awk -v n="$cpu" -v o="$before" 'BEGIN { split(n, a, " "); split(o, b, " ")
      if (a[2] > b[2] && a[1] >= b[1]) printf "%.1f", (a[1] - b[1]) * 100 / (a[2] - b[2]) }')"
  fi
  printf '%s\n' "$cpu" >"$STATE/cpu"
fi

# Each mount's use and inodes, in %: `<mount> TAB <used> TAB <inodes>`, `-` for one df didn't give.
DF_SKIP=(-x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs)
DISKS=$(awk 'FNR == 1 { f++; next }
  { m = $7; for (i = 8; i <= NF; i++) m = m " " $i; p = $6; sub(/%$/, "", p); if (p !~ /^[0-9]+$/) next
    if (f == 1) u[m] = p; else n[m] = p; ms[m] = 1 }
  END { for (m in ms) print m "\t" (m in u ? u[m] : "-") "\t" (m in n ? n[m] : "-") }' \
  <(t 10 df -PkT "${DF_SKIP[@]}" 2>/dev/null </dev/null) <(t 10 df -PkTi "${DF_SKIP[@]}" 2>/dev/null </dev/null) |
  grep -E "^/[^[:cntrl:]]{0,255}"$'\t' | head -n 64)
while IFS=$'\t' read -r m u n; do
  [ -n "$m" ] || continue
  sample disk.used "$m" "$u"
  sample disk.inodes "$m" "$n"
done <<<"$DISKS"
# A mount df gave no inodes for (btrfs) is judged on its use alone.
num_or_zero() { if [[ $1 =~ ^[0-9]+$ ]]; then printf '%s' "$1"; else printf 0; fi; }

# Site checks (server observability): each site as the app asks it, on the Server itself (curl's --resolve to
# 127.0.0.1), all at once, each within 10 s, without following a redirect; status 0 when nothing answered.
SITE_ANSWERS=()
if [ "${#SITE_NAME[@]}" -gt 0 ] && command -v curl >/dev/null 2>&1 && sitedir=$(mktemp -d 2>/dev/null); then
  pids=()
  for i in "${!SITE_NAME[@]}"; do
    scheme=http
    if [ "${SITE_TLS[$i]}" = 1 ]; then scheme=https; fi
    curl -s -o /dev/null -w '%{http_code} %{time_total}' --max-time 10 --proto =http,https --max-redirs 0 \
      --resolve "${SITE_NAME[$i]}:${SITE_PORT[$i]}:127.0.0.1" -- "$scheme://${SITE_NAME[$i]}:${SITE_PORT[$i]}${SITE_PATH[$i]}" \
      >"$sitedir/$i" 2>/dev/null </dev/null &
    pids+=("$!")
  done
  wait "${pids[@]}" 2>/dev/null
  for i in "${!SITE_NAME[@]}"; do
    code='' secs=''
    read -r code secs _ 2>/dev/null <"$sitedir/$i"
    [[ $code =~ ^[0-9]{3}$ && $secs =~ ^[0-9]{1,3}(\.[0-9]{1,6})?$ ]] || continue
    SITE_ANSWERS[$i]=$((10#$code))
    sample site.status "${SITE_NAME[$i]}${SITE_PATH[$i]}" "${SITE_ANSWERS[$i]}"
    sample site.ms "${SITE_NAME[$i]}${SITE_PATH[$i]}" "$(awk -v s="$secs" 'BEGIN { printf "%d", s * 1000 + 0.5 }')"
  done
  rm -rf -- "$sitedir"
fi

printf '%s' "$NEW_SAMPLES" >>"$SAMPLES"
# Seven days, at most 20 MiB: kept to the newest whole lines.
size=$(wc -c <"$SAMPLES" 2>/dev/null | tr -cd 0-9)
first=$(head -c 16 "$SAMPLES" 2>/dev/null | cut -f1 | head -n 1)
if [ "${size:-0}" -gt $((20 * 1024 * 1024)) ] || { [[ $first =~ ^[0-9]+$ ]] && [ "$first" -lt $((NOW - 7 * DAY - 3600)) ]; }; then
  awk -v c=$((NOW - 7 * DAY)) '$1 >= c' "$SAMPLES" | tail -c $((16 * 1024 * 1024)) | awk 'NR > 1 || /^[0-9]+\t/' >"$SAMPLES.new" &&
    mv -f "$SAMPLES.new" "$SAMPLES"
fi

# ── The rules ───────────────────────────────────────────────────────────────────────────────────────────────────
# Each condition: <rule> TAB <subject> TAB <severity> TAB <size> TAB <title> TAB <body>.
CONDITIONS=''
EVALUATED=' '
cond() { CONDITIONS+="$1"$'\t'"$2"$'\t'"$3"$'\t'"$4"$'\t'"$5"$'\t'"$6"$'\n'; }

if on serviceDown; then
  EVALUATED+='serviceDown '
  : >"$STATE/down.tsv.new"
  for unit in ${UNITS[@]+"${UNITS[@]}"}; do
    state=$(t 10 systemctl is-active -- "$unit" 2>/dev/null </dev/null | head -n 1)
    [[ $state =~ ^[a-z-]{1,32}$ ]] || state=unknown
    down=0
    case $state in
      active | activating | reloading) ;;
      *) down=$(($(U=$unit awk -F'\t' '$1 == ENVIRON["U"] { print $2 + 0; exit }' "$STATE/down.tsv" 2>/dev/null) + 1)) ;;
    esac
    printf '%s\t%s\n' "$unit" "$down" >>"$STATE/down.tsv.new"
    name=${unit%.*}
    if [ "$down" -ge 2 ]; then cond serviceDown "$unit" high 1 "$name is down" "$name is $state in $down checks in a row."; fi
  done
  mv -f "$STATE/down.tsv.new" "$STATE/down.tsv"
fi

if on disk; then
  EVALUATED+='disk '
  pct=$(rule disk pct 90)
  while IFS=$'\t' read -r m u n; do
    [ -n "$m" ] || continue
    u=$(num_or_zero "$u")
    n=$(num_or_zero "$n")
    worst=$u
    if [ "$n" -gt "$worst" ]; then worst=$n; fi
    if [ "$worst" -ge "$pct" ]; then
      severity=high
      if [ "$worst" -ge 98 ]; then severity=critical; fi
      if [ "$n" -gt "$u" ]; then what="$m has used $n% of its inodes."; else what="$m is $u% full."; fi
      cond disk "$m" "$severity" 1 "$m is $worst% full" "$what"
    fi
  done <<<"$DISKS"
fi

if on kernel; then
  EVALUATED+='kernel '
  if [ -e "$ROOT/run/reboot-required" ] || [ -e "$ROOT/var/run/reboot-required" ]; then
    asked=$(head -n 64 "$ROOT/run/reboot-required.pkgs" 2>/dev/null | grep -E "$PKG_RE" | sort -u | head -n 3 | paste -sd, - | sed 's/,/, /g')
    cond kernel '' medium 1 'Reboot needed' "${asked:+Asked for by $asked.}"
  fi
fi

if on securityUpdates && command -v apt-get >/dev/null 2>&1; then
  EVALUATED+='securityUpdates '
  if stale "$STATE/apt.stamp"; then
    if out=$(t 120 apt-get -s -o Debug::NoLocking=1 -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= dist-upgrade 2>/dev/null </dev/null); then
      # Each security update's package, with when it was first seen waiting.
      printf '%s\n' "$out" | awk '/^Inst / && /-security|Debian-Security/ { print $2 }' | grep -E "$PKG_RE" |
        sort -u | head -n 500 >"$STATE/security.names"
      touch "$STATE/security.tsv"
      awk -F'\t' -v now="$NOW" 'FILENAME == ARGV[1] { seen[$1] = $2; next } { print $1 "\t" ($1 in seen ? seen[$1] : now) }' \
        "$STATE/security.tsv" "$STATE/security.names" >"$STATE/security.tsv.new"
      mv -f "$STATE/security.tsv.new" "$STATE/security.tsv"
      rm -f "$STATE/security.names"
      printf '%s\n' "$NOW" >"$STATE/apt.stamp"
    fi
  fi
  days=$(rule securityUpdates days 3)
  waiting=$(awk -F'\t' -v due=$((NOW - days * DAY)) '$2 <= due { print $1 }' "$STATE/security.tsv" 2>/dev/null | sort)
  count=$(printf '%s' "$waiting" | grep -c .)
  if [ "$count" -gt 0 ]; then
    names=$(printf '%s\n' "$waiting" | head -n 3 | paste -sd, - | sed 's/,/, /g')
    if [ "$count" -gt 3 ]; then names="$names and $((count - 3)) more"; fi
    cond securityUpdates '' high "$count" "$(plural "$count" 'security update') waiting over $(plural "$days" day)" "$names"
  fi
fi

if on certificate && command -v openssl >/dev/null 2>&1; then
  EVALUATED+='certificate '
  if stale "$STATE/certs.stamp"; then
    # The names nginx serves, each certificate as nginx serves it (no key or file read): one that doesn't name it is
    # nginx's default, never counted for it.
    : >"$STATE/certs.tsv.new"
    while read -r name; do
      [ -n "$name" ] || continue
      pem=$(t 10 openssl s_client -connect 127.0.0.1:443 -servername "$name" </dev/null 2>/dev/null |
        sed -n '/-----BEGIN CERTIFICATE-----/,/-----END CERTIFICATE-----/p')
      [ -n "$pem" ] || continue
      printf '%s\n' "$pem" | openssl x509 -noout -checkhost "$name" 2>/dev/null | grep -q 'does match' || continue
      end=$(printf '%s\n' "$pem" | openssl x509 -noout -enddate 2>/dev/null | sed -n 's/^notAfter=//p')
      at=$(date -u -d "$end" +%s 2>/dev/null)
      if [[ $at =~ ^[0-9]{1,12}$ ]]; then printf '%s\t%s\n' "$name" "$at" >>"$STATE/certs.tsv.new"; fi
    done < <(cat "$ROOT"/etc/nginx/sites-enabled/* "$ROOT"/etc/nginx/conf.d/*.conf 2>/dev/null |
      awk '{ sub(/#.*/, "") } $1 == "server_name" { for (i = 2; i <= NF; i++) { n = $i; sub(/;$/, "", n); print n } }' |
      grep -E "$HOST_RE" | sort -u | head -n 50)
    mv -f "$STATE/certs.tsv.new" "$STATE/certs.tsv"
    printf '%s\n' "$NOW" >"$STATE/certs.stamp"
  fi
  days=$(rule certificate days 14)
  critical=$(rule certificate criticalDays 3)
  touch "$STATE/certs.tsv"
  while IFS=$'\t' read -r name at; do
    [[ $at =~ ^[0-9]{1,12}$ ]] || continue
    left=$((at - NOW))
    [ "$left" -le $((days * DAY)) ] || continue
    severity=high
    if [ "$left" -le $((critical * DAY)) ]; then severity=critical; fi
    if [ "$left" -le 0 ]; then
      cond certificate "$name" "$severity" 1 "The certificate for $name has expired" 'Renew it, then check nginx serves the new one.'
    else
      cond certificate "$name" "$severity" 1 "The certificate for $name expires in $(plural $((left / DAY)) day)" 'Renew it before then.'
    fi
  done <"$STATE/certs.tsv"
fi

if on siteDown && [ "${#SITE_ANSWERS[@]}" -gt 0 ]; then
  EVALUATED+='siteDown '
  touch "$STATE/sites.tsv"
  : >"$STATE/sites.tsv.new"
  for i in "${!SITE_NAME[@]}"; do
    [ -n "${SITE_ANSWERS[$i]-}" ] || continue
    code=${SITE_ANSWERS[$i]}
    key="${SITE_NAME[$i]}${SITE_PATH[$i]}"
    # As expected: that status, else any 2xx or 3xx.
    if [ "${SITE_EXPECT[$i]}" != - ]; then
      [ "$code" -eq "$((10#${SITE_EXPECT[$i]}))" ] && bad=0 || bad=1
    else
      [ "$code" -ge 200 ] && [ "$code" -lt 400 ] && bad=0 || bad=1
    fi
    if [ "$bad" = 1 ]; then bad=$(($(K=$key awk -F'\t' '$1 == ENVIRON["K"] { print $2 + 0; exit }' "$STATE/sites.tsv") + 1)); fi
    printf '%s\t%s\n' "$key" "$bad" >>"$STATE/sites.tsv.new"
    if [ "$bad" -ge 2 ]; then
      if [ "$code" = 0 ]; then what="It didn’t answer in $bad checks in a row."; else what="It answered $code in $bad checks in a row."; fi
      cond siteDown "$key" high 1 "$key is down" "$what"
    fi
  done
  mv -f "$STATE/sites.tsv.new" "$STATE/sites.tsv"
fi

# A rule switched off holds nothing: its alerts resolve as for a rule that ran.
for r in serviceDown disk kernel securityUpdates certificate siteDown; do
  on "$r" || EVALUATED+="$r "
done

# ── Alerts: what changed since the last run, and what to say ────────────────────────────────────────────────────
# Each line out: notify|keep, then the alert's columns, then the condition's body. An alert opens firing and is told
# once; a higher severity or a larger set is told again, and kernel and securityUpdates remind after their days. A
# rule that ran without its condition resolves the alert after 2 runs in a row, quietly. Resolved alerts stay a week.
ALERTS=$STATE/alerts.tsv
touch "$ALERTS"
printf '%s' "$CONDITIONS" >"$STATE/conditions.tsv"
# Fields go out separated by \037: unlike a tab, read keeps an empty one (a server-wide rule's subject).
PLAN=$(awk -F'\t' -v OFS=$'\037' -v now="$NOW" -v day="$DAY" -v evaluated="$EVALUATED" \
  -v kernel="$(rule kernel reminderDays 7)" -v updates="$(rule securityUpdates reminderDays 7)" '
  function rank(s) { return s == "critical" ? 4 : s == "high" ? 3 : s == "medium" ? 2 : s == "low" ? 1 : 0 }
  FILENAME == ARGV[1] { if (NF == 11) { key = $1 SUBSEP $2; old[key] = $0; order[++n] = key }; next }
  {
    key = $1 SUBSEP $2; held[key] = 1
    if (!(key in old) || split(old[key], a, "\t") < 11 || a[4] != "firing") {
      print "notify", $1, $2, $3, "firing", now, "", "", $4, 0, now, $5, $6
      next
    }
    remind = $1 == "kernel" ? kernel : $1 == "securityUpdates" ? updates : 0
    tell = rank($3) > rank(a[3]) || $4 + 0 > a[8] + 0 || (remind > 0 && a[6] != "" && now - a[6] >= remind * day)
    changed = ($3 != a[3] || $4 != a[8] || $5 != a[11]) ? now : a[10]
    print tell ? "notify" : "keep", $1, $2, $3, "firing", a[5], a[6], a[7], $4, 0, changed, $5, $6
  }
  END {
    for (i = 1; i <= n; i++) {
      key = order[i]
      if (key in held) continue
      split(old[key], a, "\t")
      state = a[4]; clear = a[9]; changed = a[10]
      if (state == "firing" && index(evaluated, " " a[1] " ") > 0) {
        clear = a[9] + 1
        if (clear >= 2) { state = "resolved"; changed = now }
      } else if (state != "firing" && now - a[10] >= 7 * day) continue
      print "keep", a[1], a[2], a[3], state, a[5], a[6], a[7], a[8], clear, changed, a[11], ""
    }
  }' "$ALERTS" "$STATE/conditions.tsv")
rm -f "$STATE/conditions.tsv"

json() {
  local s=${1//\\/\\\\}
  printf '"%s"' "${s//\"/\\\"}"
}
post() {
  curl --proto =https --proto-redir =https -fsS -m 10 --retry 2 -o /dev/null -H "Content-Type: $1" --data-binary @- \
    -K <(printf 'url = "%s"\n' "$HOOK_URL") 2>/dev/null
}
# send <rule> <severity> <title> <body>: prints how it went out (webhook, else email), or nothing.
send() {
  local text="$HOST · $3" via='' at
  at=$(date -u -d "@$NOW" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null)
  if [ -n "$WEBHOOK" ] && [ -n "$HOOK_URL" ]; then
    case $WEBHOOK in
      json)
        printf '{"server":%s,"rule":%s,"severity":%s,"title":%s,"at":%s}' "$(json "$HOST")" "$(json "$1")" \
          "$(json "$2")" "$(json "$3")" "$(json "${at:-$NOW}")" | post application/json
        ;;
      slack) printf '{"text":%s}' "$(json "$text")" | post application/json ;;
      discord) printf '{"content":%s}' "$(json "$text")" | post application/json ;;
      ntfy) printf '%s' "$text" | post 'text/plain; charset=utf-8' ;;
    esac && via=webhook || echo 'monitor-watch: the webhook failed' >&2
  fi
  if [ "$EMAIL" = 1 ] && [ -n "$MAIL_TO" ] && [ -x "$SENDMAIL" ]; then
    if printf 'To: %s\nSubject: %s: %s\nContent-Type: text/plain; charset=UTF-8\n\n%s\n%s\n' "$MAIL_TO" "$HOST" "$3" "$3" "$4" |
      t 30 "$SENDMAIL" -t -i >/dev/null 2>&1; then
      via=${via:-email}
    else
      echo 'monitor-watch: sendmail failed' >&2
    fi
  fi
  printf '%s' "$via"
}

sent=$(awk -v since=$((NOW - 3600)) '$1 > since' "$STATE/sent.tsv" 2>/dev/null)
count=$(printf '%s' "$sent" | grep -c .)
folded=0
: >"$ALERTS.new"
channels_on() { { [ -n "$WEBHOOK" ] && [ -n "$HOOK_URL" ]; } || { [ "$EMAIL" = 1 ] && [ -n "$MAIL_TO" ]; }; }
while IFS=$'\037' read -r action r subject severity state fired sentat via size clear changed title body; do
  [ -n "$action" ] || continue
  if [ "$action" = notify ] && ! channels_on; then action=keep; fi
  if [ "$action" = notify ]; then
    if [ "$count" -ge "$PERHOUR" ]; then
      folded=$((folded + 1))
    else
      how=$(send "$r" "$severity" "$title" "$body")
      if [ -n "$how" ]; then
        sentat=$NOW
        via=$how
        count=$((count + 1))
        sent+=$'\n'"$NOW"
      fi
    fi
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$r" "$subject" "$severity" "$state" "$fired" "$sentat" "$via" \
    "$size" "$clear" "$changed" "$title" >>"$ALERTS.new"
done <<<"$PLAN"
mv -f "$ALERTS.new" "$ALERTS"
printf '%s\n' "$sent" | grep . >"$STATE/sent.tsv"

if [ "$folded" -gt 0 ]; then
  last=$(head -c 16 "$STATE/fold.stamp" 2>/dev/null | tr -cd 0-9)
  if [ -z "$last" ] || [ $((NOW - last)) -ge 3600 ]; then
    if [ -n "$(send info info "$(plural "$folded" 'more alert') on $HOST" 'Open the server to see them.')" ]; then
      printf '%s\n' "$NOW" >"$STATE/fold.stamp"
    fi
  fi
fi

printf '%s\n' "$NOW" >"$STATE/last-run"

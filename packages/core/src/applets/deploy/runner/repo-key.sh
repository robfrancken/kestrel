# The deploy key and the git host's key on the server (deploy Phase 2 plan §3.6; DEPLOY-19): static text that
# repo-key.ts puts after the values it sets, as shellQuote'd assignments (M the marker, K the key file, and each
# function's own), and before the one function it calls. Nothing here is interpolated by the core. No function reads
# the private key: ssh-keygen writes it, and only its public half (the .pub file) is read. known_hosts is the SSH
# user's own, named by $HOME so the tests can move it. Runs with bash 3.2 too (macOS, in the tests).

key_say() { printf '\036%s\037%s\037%s\n' "$M" "$1" "$2"; }

# The public half and its fingerprint, when the key exists.
key_public() {
  [ -f "$K.pub" ] || return 0
  key_say pub "$(head -n 1 "$K.pub" | tr -d '\036\037\r')"
  key_say fingerprint "$(ssh-keygen -lf "$K.pub" 2>/dev/null | head -n 1 | tr -d '\036\037\r')"
}

# The git host's keys: H the host, PORT its port.
key_scan() { ssh-keyscan -T 10 -p "$PORT" -t ed25519,ecdsa,rsa -- "$H" 2>/dev/null; }

# Whether ssh trusts the host already: HK is the host as known_hosts names it ("host", or "[host]:port").
key_known() {
  ssh-keygen -F "$HK" -f "$HOME/.ssh/known_hosts" >/dev/null 2>&1 ||
    ssh-keygen -F "$HK" -f /etc/ssh/ssh_known_hosts >/dev/null 2>&1
}

# deploy.repoKey.get: the public half, and with a host (H not empty) whether it is known and its keys' fingerprints.
key_get() {
  local line
  key_public
  [ -n "$H" ] || return 0
  if key_known; then key_say known 1; else key_say known 0; fi
  key_scan | ssh-keygen -lf - 2>/dev/null | while IFS= read -r line; do
    key_say hostkey "$(printf '%s' "$line" | tr -d '\036\037\r')"
  done
}

# deploy.repoKey.create: an ed25519 key with no passphrase and the comment C in META (mode 700), then its public half.
# For the script strategy (P, the checkout), the checkout's git uses it through core.sshCommand (KS). Exits 3 when a
# key is there already, which is never replaced, 4 when P isn't a git clone, 1 when a step fails.
key_create() {
  if [ -n "$P" ] && { [ ! -d "$P/.git" ] || [ -L "$P/.git" ]; }; then exit 4; fi
  if [ -e "$K" ] || [ -L "$K" ] || [ -e "$K.pub" ] || [ -L "$K.pub" ]; then exit 3; fi
  mkdir -p -- "$META" && chmod 700 "$META" || exit 1
  umask 077
  ssh-keygen -q -t ed25519 -N '' -C "$C" -f "$K" </dev/null >/dev/null 2>&1 || exit 1
  if [ -n "$P" ]; then git -C "$P" config core.sshCommand "$KS" || exit 1; fi
  key_public
}

# deploy.repoKey.trustHost: scans the host again, and appends to the SSH user's known_hosts only the key whose
# fingerprint is FP, the one the user saw. Exits 3 when no key the host offers now has it (it changed since), 5 when
# ssh already trusts another key of that type for the host (a changed host key is never replaced here), 6 when ~/.ssh
# or its known_hosts is a link or another user's (review of #291: never written through), 1 when a write fails. A key
# ssh trusts already is not added again.
key_trust() {
  local line fingerprint match='' type known path
  for path in "$HOME/.ssh" "$HOME/.ssh/known_hosts"; do
    if [ -L "$path" ] || { [ -e "$path" ] && [ ! -O "$path" ]; }; then exit 6; fi
  done
  while IFS= read -r line; do
    case "$line" in '' | '#'*) continue ;; esac
    fingerprint=$(printf '%s\n' "$line" | ssh-keygen -lf - 2>/dev/null | awk '{ print $2 }')
    if [ "$fingerprint" = "$FP" ]; then
      match=$line
      break
    fi
  done <<< "$(key_scan)"
  [ -n "$match" ] || exit 3
  [[ $match =~ ^[^[:space:]]+\ (ssh-ed25519|ecdsa-sha2-nistp(256|384|521)|ssh-rsa)\ [A-Za-z0-9+/]+=*$ ]] || exit 3
  type=$(printf '%s\n' "$match" | ssh-keygen -lf - 2>/dev/null | sed -n 's/.*(\([A-Z0-9]*\))$/\1/p')
  known=$(ssh-keygen -l -F "$HK" -f "$HOME/.ssh/known_hosts" 2>/dev/null |
    awk -v type="$type" '!/^#/ && $2 == type { print $3 }')
  for fingerprint in $known; do
    [ "$fingerprint" != "$FP" ] || return 0
  done
  [ -z "$known" ] || exit 5
  if [ ! -d "$HOME/.ssh" ]; then mkdir -m 700 -- "$HOME/.ssh" || exit 1; fi
  umask 077
  printf '%s\n' "$match" >> "$HOME/.ssh/known_hosts" || exit 1
}

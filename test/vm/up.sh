#!/usr/bin/env bash
# pnpm test:vm:up: launches the two provisioning VMs with a fresh test key and root password (test/vm/README.md).
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_multipass
command -v ssh-keygen >/dev/null 2>&1 || die "ssh-keygen not found: it makes the run's test key."

for release in "${RELEASES[@]}"; do
  name="$(vm_name "$release")"
  if vm_exists "$name"; then
    die "$name already exists: run pnpm test:vm:down first, so each run gets a fresh key and password."
  fi
done

# Everything below is readable by this user only.
umask 077
remove_state
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

exe="$(exe_name)"
# Only ever at the path given: never ~/.ssh.
ssh-keygen -q -t ed25519 -N '' -C "$exe-vm-test" -f "$KEY_FILE"
password="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
[[ "$password" =~ ^[0-9a-f]{32}$ ]] || die "couldn't generate the root password."
printf '%s\n' "$password" >"$PASSWORD_FILE"
public_key="$(cat "$KEY_FILE.pub")"
[[ "$public_key" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+\ [a-z0-9-]+$ ]] || die "unexpected test key: $KEY_FILE.pub"

# Root logs in with the run's key. ssh_pwauth makes cloud-init write 50-cloud-init.conf with PasswordAuthentication
# yes, as many cloud images do, so provisioning has to win over it. Root and the image's ubuntu user get the run's
# password: Ubuntu's sshd refuses root's password by default, so password login over SSH is proved with ubuntu.
cat >"$CLOUD_INIT_FILE" <<YAML
#cloud-config
# A throwaway VM for the provisioning tests (test/vm/README.md), generated per run. Never commit it.
ssh_pwauth: true
disable_root: false
ssh_authorized_keys:
  - "$public_key"
chpasswd:
  expire: false
  users:
    - name: root
      password: "$password"
      type: text
    - name: ubuntu
      password: "$password"
      type: text
YAML

# The same, without the ubuntu user's entry (its name, password and type lines).
awk '/- name: ubuntu$/ { skip = 3 } skip > 0 { skip--; next } { print }' "$CLOUD_INIT_FILE" >"$ROCKY_CLOUD_INIT_FILE"

entries=()
ssh_config=""
for release in "${RELEASES[@]}"; do
  name="$(vm_name "$release")"
  image="$release"
  init="$CLOUD_INIT_FILE"
  if [[ "$release" == rocky9 ]]; then
    image="$SUITE_VM_ROCKY_IMAGE"
    init="$ROCKY_CLOUD_INIT_FILE"
  fi
  printf 'Launching %s (%s)…\n' "$name" "$release"
  multipass launch "$image" --name "$name" --cpus 2 --memory 2G --disk 12G \
    --cloud-init "$init" --timeout 900
  # cloud-init exits 2 when it finished with warnings (a deprecated key, say): the VM is still usable.
  status=0
  multipass exec "$name" -- cloud-init status --wait >/dev/null || status=$?
  ((status == 0 || status == 2)) ||
    die "cloud-init failed on $name (exit $status): see multipass exec $name -- cloud-init status --long."
  address="$(vm_field "$name" Ipv4)"
  [[ "$address" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die "$name has no IPv4 address."
  entries+=("{\"name\":\"$name\",\"release\":\"$release\",\"address\":\"$address\"}")
  # Its own known_hosts, and -F skips ~/.ssh/config: nothing under ~/.ssh is read or written.
  ssh_config+="Host $name
  HostName $address
  User root
  IdentityFile \"$KEY_FILE\"
  IdentitiesOnly yes
  UserKnownHostsFile \"$STATE_DIR/known_hosts\"
  StrictHostKeyChecking accept-new
"
done

(
  IFS=,
  printf '{"vms":[%s]}\n' "${entries[*]}"
) >"$VMS_FILE"
printf '%s' "$ssh_config" >"$STATE_DIR/ssh_config"

printf '\nReady. The addresses are in %s.\n' "$VMS_FILE"
printf 'Log in with: ssh -F "%s" %s\n' "$STATE_DIR/ssh_config" "$(vm_name "${RELEASES[0]}")"

# Shared by the provisioning VM scripts (deploy Phase 3 plan §6 PR 9, "The harness"). Sourced, never run.
#
# Two Multipass VMs, Ubuntu 24.04 and 26.04, named after the executable name in packages/brand/brand.json. Everything a
# run generates (the test key, the root password, cloud-init, the VMs' addresses) lives in test/vm/.state/, which git
# ignores and only this user can read. Nothing here reads or writes ~/.ssh or any other key.

VM_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$VM_DIR/../.." && pwd)"
STATE_DIR="$VM_DIR/.state"
VMS_FILE="$STATE_DIR/vms.json"
KEY_FILE="$STATE_DIR/id_ed25519"
PASSWORD_FILE="$STATE_DIR/root-password"
CLOUD_INIT_FILE="$STATE_DIR/cloud-init.yaml"

# The releases, each with its VM's name suffix. Server observability (item 6): with SUITE_VM_ROCKY_IMAGE set to a Rocky
# Linux 9 GenericCloud image Multipass can launch (a URL, or a file:// path), a third VM, release rocky9, for the dnf
# tests.
RELEASES=("24.04" "26.04")
[[ -z "${SUITE_VM_ROCKY_IMAGE:-}" ]] || RELEASES+=("rocky9")
# Every VM a run may have launched, for down and status, whatever this shell's SUITE_VM_ROCKY_IMAGE.
ALL_RELEASES=("24.04" "26.04" "rocky9")
# Rocky's image has no ubuntu user, so its cloud-init sets root's password only.
ROCKY_CLOUD_INIT_FILE="$STATE_DIR/cloud-init-rocky.yaml"

die() {
  printf '%s\n' "$*" >&2
  exit 1
}

require_multipass() {
  command -v multipass >/dev/null 2>&1 ||
    die "multipass not found: install Multipass (https://canonical.com/multipass) to run the provisioning VMs. Nothing was changed."
}

# The executable name from brand.json, checked to be a plain lowercase name before it goes into a VM name.
exe_name() {
  local name
  name="$(node -p "require(process.argv[1]).executableName" "$REPO_DIR/packages/brand/brand.json")"
  [[ "$name" =~ ^[a-z][a-z0-9-]{0,30}$ ]] || die "unexpected executableName in packages/brand/brand.json: $name"
  printf '%s\n' "$name"
}

# The VM for a release: <exe>-vm-2404, <exe>-vm-2604, <exe>-vm-rocky9.
vm_name() {
  printf '%s-vm-%s\n' "$(exe_name)" "${1//./}"
}

# 0 when Multipass knows the VM, in any state.
vm_exists() {
  multipass info "$1" >/dev/null 2>&1
}

# One field of `multipass info --format csv` (a header line, then the VM's line), by its header name. Of several
# addresses, the first.
vm_field() {
  multipass info "$1" --format csv |
    awk -F, -v want="$2" 'NR == 1 { for (i = 1; i <= NF; i++) if ($i == want) col = i } NR == 2 && col { print $col }' |
    cut -d';' -f1
}

# Removes the run's state folder, only ever test/vm/.state itself.
remove_state() {
  [[ "$STATE_DIR" == "$REPO_DIR/test/vm/.state" ]] || die "refusing to remove $STATE_DIR"
  rm -rf -- "$STATE_DIR"
}

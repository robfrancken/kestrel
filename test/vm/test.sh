#!/usr/bin/env bash
# pnpm test:vm: the provisioning VM tests (deploy Phase 3 plan PR 9b), against the VMs pnpm test:vm:up launched.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_multipass
[[ -f "$VMS_FILE" ]] || die "No provisioning VMs: run pnpm test:vm:up first."
for release in "${RELEASES[@]}"; do
  name="$(vm_name "$release")"
  vm_exists "$name" || die "$name isn't launched: run pnpm test:vm:down, then pnpm test:vm:up."
  state="$(vm_field "$name" State)"
  [[ "$state" == "Running" ]] || die "$name is $state: start it with multipass start $name."
done

# The tests read the addresses, the key and the password from here.
export SUITE_VM_STATE="$STATE_DIR"
cd "$REPO_DIR"
# packages/core/test/vm/ holds the VM tests from PR 9b on. Run on their own, outside pnpm test, one file at a time:
# every file works on the same two VMs.
vitest=(pnpm exec vitest run --root packages/core --no-file-parallelism)
# `pnpm test:vm test/vm/logs.vm.test.ts`: only the files named. A deploy Phase 4 file provisions fresh VMs first.
if (($# > 0)); then exec "${vitest[@]}" "$@"; fi
# Provisioning first, on the VMs as cloud-init left them; the deploy Phase 4 scenarios build on what it leaves.
"${vitest[@]}" test/vm/provision.vm.test.ts
exec "${vitest[@]}" test/vm --exclude '**/provision.vm.test.ts' --passWithNoTests

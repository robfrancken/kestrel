#!/usr/bin/env bash
# pnpm test:vm:status: each provisioning VM's state and address, and whether this run's state is there.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_multipass

for release in "${ALL_RELEASES[@]}"; do
  name="$(vm_name "$release")"
  if vm_exists "$name"; then
    printf '%s: %s, %s\n' "$name" "$(vm_field "$name" State)" "$(vm_field "$name" Ipv4)"
  else
    printf '%s: not launched\n' "$name"
  fi
done

if [[ -f "$VMS_FILE" ]]; then
  printf 'State: %s\n' "$STATE_DIR"
else
  printf 'State: none (run pnpm test:vm:up)\n'
fi

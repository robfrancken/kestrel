#!/usr/bin/env bash
# pnpm test:vm:down: deletes and purges the two provisioning VMs, and only them, then this run's key and password.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_multipass

for release in "${ALL_RELEASES[@]}"; do
  name="$(vm_name "$release")"
  if vm_exists "$name"; then
    printf 'Deleting %s…\n' "$name"
    # --purge with a name purges that VM only. Never `multipass purge`, which purges every deleted VM.
    multipass delete --purge "$name"
  else
    printf '%s: not launched\n' "$name"
  fi
done

remove_state
printf 'Removed %s.\n' "$STATE_DIR"

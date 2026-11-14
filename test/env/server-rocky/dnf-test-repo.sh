#!/bin/bash
# server-rocky's local dnf repository (monitor applet design §6, D13), made ready once at image build time, after every
# package is in. The Dockerfile's first stage built it: file:///srv/dnf-test holds suite-dummy 1.1 alone, and its
# updateinfo marks 1.1 as a security update (SUITE-2026:0001), while 1.0 is installed. This switches Rocky's own
# repositories off and fills dnf's system cache with the local one alone, so the monitor's cache-only reads (`dnf -C`,
# which lets any login read the system cache) need no network. Then it checks them as a login that isn't root.
# Test-only: never add this repository to a real server.
set -euo pipefail

for repo in /etc/yum.repos.d/*.repo; do
  if [ "$repo" != /etc/yum.repos.d/suite-test.repo ]; then
    sed -i 's/^enabled[[:space:]]*=[[:space:]]*1[[:space:]]*$/enabled=0/' "$repo"
  fi
done
dnf clean all
dnf makecache
# Readable by every login, whatever modes dnf gave its cache files.
chmod -R a+rX /var/cache/dnf

# What the monitor will read: 1.1 pending (check-update exits 100 when updates wait), flagged as a security update.
status=0
pending=$(runuser -u nobody -- dnf -C -q check-update) || status=$?
if [ "$status" != 100 ] || ! grep -qE '^suite-dummy\.noarch[[:space:]]+1\.1-1[[:space:]]+suite-test' <<<"$pending"; then
  printf 'dnf-test-repo.sh: check-update (exit %s) lists no suite-dummy 1.1:\n%s\n' "$status" "$pending" >&2
  exit 1
fi
security=$(runuser -u nobody -- dnf -C -q updateinfo list --security --available)
if ! grep -q 'suite-dummy-1\.1-1\.noarch' <<<"$security"; then
  printf 'dnf-test-repo.sh: updateinfo lists no security update for suite-dummy:\n%s\n' "$security" >&2
  exit 1
fi

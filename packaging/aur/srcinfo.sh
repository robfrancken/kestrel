#!/usr/bin/env bash
# Prepares an AUR clone for a push (WP 5.21): in a pinned Arch container, makepkg checks the PKGBUILD's sources
# against their SHA-256 and writes .SRCINFO, and namcap lints the PKGBUILD. The release workflow's `aur` job runs it,
# and so does the push by hand (docs/release.md). Needs Docker; an arm64 Mac runs the amd64 image emulated.
#
#   packaging/aur/srcinfo.sh <clone with PKGBUILD and LICENSE>
set -euo pipefail

dir=$(cd "${1:?Usage: srcinfo.sh <directory with the PKGBUILD>}" && pwd)
image='archlinux:base-devel-20261011.0.609700@sha256:061679925e5d5028f2df9395d441ce6c4b9accf0157ff3486c06b6962e014ef1'

# makepkg refuses to run as root, so it runs as a build user; the files go back to the caller's user afterwards.
docker run --rm -i --platform linux/amd64 -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" -v "$dir:/pkg" "$image" \
  bash -euo pipefail <<'SH'
pacman -Syu --noconfirm --needed namcap
useradd --create-home builder
chown -R builder: /pkg
su builder -c 'cd /pkg && makepkg --verifysource && makepkg --printsrcinfo > .SRCINFO'
namcap /pkg/PKGBUILD
chown -R "$HOST_UID:$HOST_GID" /pkg
SH

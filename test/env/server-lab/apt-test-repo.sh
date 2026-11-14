#!/bin/bash
# server-lab's local apt repository (monitor applet design §6), built once at image build time, so a pending security
# update is always there and reading it needs no network. It builds two versions of a tiny package, suite-dummy
# (Architecture all, one file under /usr/share/doc/suite-dummy), installs 1.0, and puts 1.1 alone in a `noble-security`
# suite at file:/srv/apt-test, so the simulation the monitor runs lists
#   Inst suite-dummy [1.0] (1.1 suite-test:24.04/noble-security [all])
# The suite is unsigned: the source says [trusted=yes]. Run it after every other apt step: it ends with an
# `apt-get update` of this source alone, so /var/lib/apt/lists holds this source's lists and no archive's.
# Test-only: never add this repository to a real server.
set -euo pipefail

repo=/srv/apt-test
suite=noble-security
arch=$(dpkg --print-architecture)
work=$(mktemp -d)

build_deb() { # <version>
  local dir="$work/suite-dummy_$1"
  mkdir -p "$dir/DEBIAN" "$dir/usr/share/doc/suite-dummy"
  printf 'suite-dummy %s: a test-only package (test/env/server-lab).\n' "$1" > "$dir/usr/share/doc/suite-dummy/README"
  cat > "$dir/DEBIAN/control" <<EOF
Package: suite-dummy
Version: $1
Architecture: all
Maintainer: Suite test environment <test@example.com>
Section: misc
Priority: optional
Description: test-only package for the monitor applet's pending updates
 The test environment installs 1.0 and offers 1.1 from its local
 noble-security suite. Never install it on a real server.
EOF
  dpkg-deb --build --root-owner-group "$dir" "$work/suite-dummy_${1}_all.deb" >/dev/null
}

build_deb 1.0
build_deb 1.1
dpkg -i "$work/suite-dummy_1.0_all.deb"

mkdir -p "$repo/pool/main" "$repo/dists/$suite/main/binary-$arch"
cp "$work/suite-dummy_1.1_all.deb" "$repo/pool/main/"
cd "$repo"
apt-ftparchive packages pool/main > "dists/$suite/main/binary-$arch/Packages"
gzip -9nk "dists/$suite/main/binary-$arch/Packages"
# Written outside the folder it hashes, then moved in. Suite and Codename are both noble-security; Label and Version
# make apt name the origin as it names Ubuntu's own (`Ubuntu:24.04/noble-security`).
apt-ftparchive \
  -o APT::FTPArchive::Release::Origin=suite-test \
  -o APT::FTPArchive::Release::Label=suite-test \
  -o APT::FTPArchive::Release::Suite="$suite" \
  -o APT::FTPArchive::Release::Codename="$suite" \
  -o APT::FTPArchive::Release::Version=24.04 \
  -o APT::FTPArchive::Release::Architectures="$arch" \
  -o APT::FTPArchive::Release::Components=main \
  -o APT::FTPArchive::Release::Description='Local test repository (test/env/server-lab)' \
  release "dists/$suite" > "$work/Release"
mv "$work/Release" "dists/$suite/Release"
chmod -R a+rX "$repo"
rm -rf "$work"

printf 'deb [trusted=yes] file:%s %s main\n' "$repo" "$suite" > /etc/apt/sources.list.d/suite-test.list
apt-get update \
  -o Dir::Etc::sourcelist=sources.list.d/suite-test.list \
  -o Dir::Etc::sourceparts=- \
  -o APT::Get::List-Cleanup=0

# Check what the monitor will read: 1.0 installed, 1.1 pending from noble-security.
simulation=$(apt-get -s -o Debug::NoLocking=1 dist-upgrade)
if ! grep -q '^Inst suite-dummy \[1\.0\] (1\.1 .*noble-security' <<<"$simulation"; then
  printf 'apt-test-repo.sh: the simulation lists no suite-dummy 1.1 from noble-security:\n%s\n' "$simulation" >&2
  exit 1
fi

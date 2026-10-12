#!/bin/sh
# Command-line launcher (CONN-10), bundled as <app>.app/Contents/Resources/bin/<executable> and symlinked onto the
# PATH by "Install Command-Line Tool…". Runs the app's binary with these arguments from the caller's folder, detached
# from the terminal; when the app is already running, the new instance hands them to it and quits.

# Editors built on Electron export ELECTRON_RUN_AS_NODE, which would start the app as plain Node.
unset ELECTRON_RUN_AS_NODE

# Follow the PATH symlink (and any chain of them) back to this file inside the bundle.
self="$0"
while [ -L "$self" ]; do
  link="$(readlink "$self")"
  case "$link" in
    /*) self="$link" ;;
    *) self="$(dirname "$self")/$link" ;;
  esac
done
contents="$(cd "$(dirname "$self")/../.." && pwd -P)"

# The bundle's only binary, whatever the product is called.
for binary in "$contents"/MacOS/*; do break; done
if [ ! -x "$binary" ]; then
  echo "$(basename "$0"): cannot find the app next to $self" >&2
  exit 1
fi

nohup "$binary" "$@" >/dev/null 2>&1 &

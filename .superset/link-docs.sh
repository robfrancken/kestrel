#!/bin/sh
# Superset workspace setup: link the maintainer's local planning docs into this worktree.
# docs/superpowers isn't in git (see .gitignore); the real folder lives in the main checkout.
set -eu

main="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
here="$(git rev-parse --show-toplevel)"

# The main checkout has the real folder, so there is nothing to link.
if [ "$(cd "$main" && pwd -P)" = "$(cd "$here" && pwd -P)" ]; then
  exit 0
fi

if [ ! -d "$main/docs/superpowers" ]; then
  echo "link-docs: $main/docs/superpowers not found, so this worktree has no planning docs" >&2
  exit 0
fi

mkdir -p "$here/docs"
ln -sfn "$main/docs/superpowers" "$here/docs/superpowers"

#!/usr/bin/env bash
# Packs the CLI exactly as npm would publish it, installs that tarball into an
# empty folder and runs it: what a person gets from `npx ytimesy`, before it is
# published. Prints the tarball path on the last line.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
package="$root/packages/ytimesy-cli"
want="$(node -p "require('$package/package.json').version")"
work="$(mktemp -d)"
(cd "$package" && npm pack --silent --pack-destination "$work" >/dev/null)
tarball="$(ls "$work"/ytimesy-*.tgz)"
mkdir "$work/install"
(cd "$work/install" && npm init -y >/dev/null && npm install --silent --no-audit --no-fund "$tarball")
got="$("$work/install/node_modules/.bin/ytimesy" --version)"
if [ "$got" != "$want" ]; then
  echo "The packed CLI reports \"$got\", expected \"$want\"." >&2
  exit 1
fi
"$work/install/node_modules/.bin/ytimesy" --help >/dev/null
echo "Packed CLI $want installs and runs."
echo "$tarball"

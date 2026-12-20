#!/usr/bin/env bash
# Writes e2e.yml's `files` (empty: every journey) and `shards` to GITHUB_OUTPUT.
# BASE is the pull request's base branch, empty outside a pull request.
set -euo pipefail

dir=packages/desktop/e2e
all() {
	echo "files=" >>"$GITHUB_OUTPUT"
	echo "shards=[1, 2, 3, 4, 5, 6, 7, 8]" >>"$GITHUB_OUTPUT"
	exit 0
}
[ -n "${BASE:-}" ] || all

changed=$(git diff --name-only --diff-filter=d "origin/$BASE...HEAD")
# What every journey stands on: the harness and its helpers, the workflows, the dependencies.
if grep -qE "^($dir/[^/]+\.(ts|sh)|\.github/workflows/e2e(-linux)?\.yml|scripts/(ademark|rehearsal)/|(packages/desktop/)?package\.json|pnpm-lock\.yaml)" <<<"$changed"; then
	all
fi

core=$(grep -vE '^(#|$)' "$dir/core-journeys.txt" | sed "s|.*|$dir/journeys/&.e2e.ts|")
# A name with no file would silently drop a core journey.
for file in $core; do
	[ -f "$file" ] || { echo "core-journeys.txt names a missing journey: $file" >&2; exit 1; }
done
own=$(grep -E "^$dir/journeys/.*\.e2e\.ts$" <<<"$changed" || true)
files=$(printf '%s\n%s\n' "$core" "$own" | grep . | sort -u | tr '\n' ' ')
echo "files=$files" >>"$GITHUB_OUTPUT"
echo "shards=[1, 2]" >>"$GITHUB_OUTPUT"

#!/usr/bin/env bash
# Writes e2e.yml's gate_files / gate_shards and advisory_files / advisory_shards
# to GITHUB_OUTPUT: the journeys to run, split by tier (tiers.json, tier-split.mjs).
# BASE is the pull request's base branch, empty outside a pull request.
set -euo pipefail

dir=packages/desktop/e2e
all() {
	node "$dir/tier-split.mjs" >>"$GITHUB_OUTPUT"
	exit 0
}
[ -n "${BASE:-}" ] || all

changed=$(git diff --name-only --diff-filter=d "origin/$BASE...HEAD")
# What every journey stands on: the harness itself, the workflows, the
# dependencies. A change to a package.json that leaves its dependency fields
# alone (a script, a version) does not count.
deps_changed() {
	local f
	for f in package.json packages/desktop/package.json; do
		grep -qx "$f" <<<"$changed" || continue
		local a b
		a=$(git show "origin/$BASE:$f" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const p=JSON.parse(s);console.log(JSON.stringify([p.dependencies,p.devDependencies,p.optionalDependencies,p.peerDependencies,p.pnpm,p.overrides,p.engines,p.packageManager]))}catch{console.log("x")}})')
		b=$(node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(JSON.stringify([p.dependencies,p.devDependencies,p.optionalDependencies,p.peerDependencies,p.pnpm,p.overrides,p.engines,p.packageManager]))' "$f")
		[ "$a" = "$b" ] || return 0
	done
	return 1
}
if grep -qE "^($dir/(harness|global-setup|journey-set|vitest\.config)\.ts|$dir/(plan-journeys\.sh|tier-split\.mjs|tiers\.json)|\.github/workflows/e2e(-linux)?\.yml|scripts/(ademark|rehearsal)/|pnpm-lock\.yaml)" <<<"$changed" || deps_changed; then
	all
fi

core=$(grep -vE '^(#|$)' "$dir/core-journeys.txt" | sed "s|.*|$dir/journeys/&.e2e.ts|")
# A name with no file would silently drop a core journey.
for file in $core; do
	[ -f "$file" ] || { echo "core-journeys.txt names a missing journey: $file" >&2; exit 1; }
done
own=$(grep -E "^$dir/journeys/.*\.e2e\.ts$" <<<"$changed" || true)
# A helper that only some journeys import (mods.ts, web.ts, ...): the journeys that import it.
users=""
for helper in $(grep -oE "^$dir/[^/]+\.ts$" <<<"$changed" || true); do
	name=$(basename "$helper" .ts)
	users="$users $(grep -lE "from \"\.\./$name\"" "$dir"/journeys/*.e2e.ts || true)"
done
users=$(printf '%s\n' $users)
files=$(printf '%s\n%s\n%s\n' "$core" "$own" "$users" | grep . | sort -u | tr '\n' ' ')
# shellcheck disable=SC2086
node "$dir/tier-split.mjs" $files >>"$GITHUB_OUTPUT"

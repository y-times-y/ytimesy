#!/usr/bin/env bash
# Writes e2e.yml's `files` (empty: every journey) and `shards` to GITHUB_OUTPUT.
# BASE is the pull request's base branch, empty outside a pull request.
set -euo pipefail

dir=packages/desktop/e2e
all() {
	echo "files=" >>"$GITHUB_OUTPUT"
	# A pull request waits for its answer: more, shorter groups than on main. Ten,
	# and the other checks beside them, are the 20 machines a free plan runs at once.
	if [ -n "${BASE:-}" ]; then groups=10; else groups=8; fi
	echo "shards=[$(seq 1 $groups | paste -sd , -)]" >>"$GITHUB_OUTPUT"
	exit 0
}
[ -n "${BASE:-}" ] || all

changed=$(git diff --name-only --diff-filter=d "origin/$BASE...HEAD")
# What every journey stands on: the stack they run against, the workflows, the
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
if grep -qE "^($dir/(global-setup|journey-set|vitest\.config)\.ts|$dir/(plan-journeys\.sh|journeys-reached\.mjs)|\.github/workflows/e2e(-linux)?\.yml|scripts/(ademark|rehearsal)/|pnpm-lock\.yaml)" <<<"$changed" || deps_changed; then
	all
fi

core=$(grep -vE '^(#|$)' "$dir/core-journeys.txt" | sed "s|.*|$dir/journeys/&.e2e.ts|")
# A name with no file would silently drop a core journey.
for file in $core; do
	[ -f "$file" ] || { echo "core-journeys.txt names a missing journey: $file" >&2; exit 1; }
done
own=$(grep -E "^$dir/journeys/.*\.e2e\.ts$" <<<"$changed" || true)
# The shared journey code (harness.ts, mods.ts, web.ts, ...): the journeys the
# change can reach, or all of them.
reached=""
if grep -qE "^$dir/[^/]+\.ts$" <<<"$(git diff --name-only "origin/$BASE...HEAD")"; then
	reached=$(node "$dir/journeys-reached.mjs" "origin/$BASE")
	[ "$reached" != all ] || all
fi
files=$(printf '%s\n%s\n%s\n' "$core" "$own" "$reached" | grep . | sort -u | tr '\n' ' ')
echo "files=$files" >>"$GITHUB_OUTPUT"
# About five minutes of journeys a group (tests/slow-files.json), at least two groups.
groups=$(node -e '
	const seconds = JSON.parse(require("fs").readFileSync("tests/slow-files.json", "utf8"));
	const total = process.argv[1].trim().split(/\s+/).reduce((sum, file) => sum + (seconds[file] ?? 40), 0);
	console.log(Math.min(10, Math.max(2, Math.ceil(total / 300))));
' "$files")
echo "shards=[$(seq 1 "$groups" | paste -sd , -)]" >>"$GITHUB_OUTPUT"

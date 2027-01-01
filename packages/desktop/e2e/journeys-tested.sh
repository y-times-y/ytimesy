#!/usr/bin/env bash
# Writes e2e.yml's `tree` (this commit's files) and, on a push, whether a pull
# request of this repository already passed every journey on exactly them.
# Anything unclear means no: the journeys run.
set -euo pipefail

tree=$(git rev-parse 'HEAD^{tree}')
echo "tree=$tree" >>"$GITHUB_OUTPUT"
[ "${GITHUB_EVENT_NAME:-}" = push ] || exit 0
found=$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=every-journey-$tree&per_page=100" \
	--jq '[.artifacts[] | select(.expired == false and .workflow_run.head_repository_id == .workflow_run.repository_id)] | length' || echo 0)
if [[ "$found" =~ ^[1-9][0-9]*$ ]]; then echo "tested=true" >>"$GITHUB_OUTPUT"; fi

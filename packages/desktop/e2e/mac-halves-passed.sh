#!/usr/bin/env bash
# Passes when, for every called workflow named, one of its jobs in this run
# passed ("<call> / first", "<call> / second", ...: the tries of e2e-mac.yml).
# A try that failed is never tried again, so one that passed is the last one.
set -euo pipefail

jobs=$(gh api --paginate "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/jobs?per_page=100" \
	--jq '.jobs[] | "\(.conclusion) \(.name)"')
missing=0
for call in "$@"; do
	if grep -q "^success $call / " <<<"$jobs"; then
		echo "$call passed"
	else
		echo "::error::No try of $call passed"
		missing=1
	fi
done
exit "$missing"

#!/bin/bash
# Q2 keychain phases against the packaged spike app. Usage: keychain.sh <app-binary> <state-dir>
# A watchdog kills a launch that blocks (a Keychain prompt would block it).
B="$1"; D="$2"; mkdir -p "$D"
run() { # phase, extra args...
	local phase="$1"; shift
	SPIKE_MODE=keychain SPIKE_DIR="$D" SPIKE_PHASE="$phase" SPIKE_OUT="$D/$phase.json" "$B" "$@" &
	local P=$!
	for _ in $(seq 1 25); do sleep 1; kill -0 $P 2>/dev/null || break; done
	if kill -0 $P 2>/dev/null; then echo "HUNG on $phase (a prompt?)"; kill -9 $P; fi
	echo "--- $phase"; cat "$D/$phase.json" 2>/dev/null
}
run create
run open
# keychain reset: same blob, a different keychain secret (mock keychain), then recovery
run recover --use-mock-keychain

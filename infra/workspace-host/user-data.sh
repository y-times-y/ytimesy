#!/bin/bash
# STUB: infra/workspace-host/user-data.sh (written on another branch) replaces
# this file. It only shows the placeholders infra/alchemy/src/workspace-host-user-data.ts
# fills; it starts nothing. No secret belongs here: a host enrolls with its
# instance identity and receives its Cloudflare Tunnel token from the edge.
set -euo pipefail
WORKSPACE_HOST_BUNDLE_URL='__WORKSPACE_HOST_BUNDLE_URL__'
WORKSPACE_HOST_PUBLIC_KEY='__WORKSPACE_HOST_PUBLIC_KEY__'
echo "workspace host stub: bundle ${WORKSPACE_HOST_BUNDLE_URL}, key ${#WORKSPACE_HOST_PUBLIC_KEY} bytes" >&2

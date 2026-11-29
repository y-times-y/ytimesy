#!/bin/bash
# cloud-init user data for an Ubuntu 24.04 EC2 workspace host. It installs
# Docker, gVisor (runsc, registered as a Docker runtime), Node 22 and the
# workspace host agent, then runs the agent as a systemd service on port 8443
# with a self-signed TLS certificate whose SHA-256 fingerprint is printed to
# the console log (the edge pins it).
#
# The launcher fills the two values below (or prepends `export NAME=...`):
#   WORKSPACE_HOST_BUNDLE_URL   a .tar.gz holding infra/workspace-host/ and
#                               infra/claude-runner-box/server.mjs, paths kept
#   WORKSPACE_HOST_PUBLIC_KEY   the edge's Ed25519 public key (base64 SPKI DER)
# Optional: WORKSPACE_HOST_BUNDLE_SHA256, WORKSPACE_HOST_CAPACITY,
# WORKSPACE_HOST_IMAGE. No other secret belongs on this host.
set -euo pipefail

WORKSPACE_HOST_BUNDLE_URL="${WORKSPACE_HOST_BUNDLE_URL:-__WORKSPACE_HOST_BUNDLE_URL__}"
WORKSPACE_HOST_PUBLIC_KEY="${WORKSPACE_HOST_PUBLIC_KEY:-__WORKSPACE_HOST_PUBLIC_KEY__}"
WORKSPACE_HOST_BUNDLE_SHA256="${WORKSPACE_HOST_BUNDLE_SHA256:-}"
WORKSPACE_HOST_CAPACITY="${WORKSPACE_HOST_CAPACITY:-}"
WORKSPACE_HOST_IMAGE="${WORKSPACE_HOST_IMAGE:-ubuntu:24.04}"
case "$WORKSPACE_HOST_BUNDLE_URL$WORKSPACE_HOST_PUBLIC_KEY" in
	*__WORKSPACE_HOST_*) echo "workspace-host: bundle URL or public key not filled in" > /dev/console; exit 1 ;;
esac

APP_DIR=/opt/ytimesy
STATE_DIR=/var/lib/workspace-host
export DEBIAN_FRONTEND=noninteractive

apt-get update
apt-get install -y --no-install-recommends ca-certificates curl gnupg openssl docker.io iptables

# gVisor from its apt repository.
curl -fsSL https://gvisor.dev/archive.key | gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" \
	> /etc/apt/sources.list.d/gvisor.list
apt-get update
apt-get install -y runsc

# overlay2=none keeps container writes in Docker's own overlay (not a gVisor
# in-sandbox overlay), so `docker commit` sees them and forks carry /workspace.
mkdir -p /etc/docker
cat > /etc/docker/daemon.json <<'JSON'
{
	"runtimes": {
		"runsc": { "path": "/usr/bin/runsc", "runtimeArgs": ["--overlay2=none"] }
	},
	"log-driver": "local"
}
JSON
systemctl enable docker
systemctl restart docker

# Node 22 for the agent.
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs

# The agent bundle.
mkdir -p "$APP_DIR" "$STATE_DIR"
curl -fsSL --retry 5 -o /tmp/workspace-host.tar.gz "$WORKSPACE_HOST_BUNDLE_URL"
if [ -n "$WORKSPACE_HOST_BUNDLE_SHA256" ]; then
	echo "$WORKSPACE_HOST_BUNDLE_SHA256  /tmp/workspace-host.tar.gz" | sha256sum --check --strict
fi
tar -xzf /tmp/workspace-host.tar.gz -C "$APP_DIR"
test -f "$APP_DIR/infra/workspace-host/server.mjs"
test -f "$APP_DIR/infra/claude-runner-box/server.mjs"

# The service user can drive Docker (root-equivalent on this host, by design:
# the host exists only to run workspaces) but holds nothing else.
id workspace-host >/dev/null 2>&1 || useradd --system --home-dir "$STATE_DIR" --shell /usr/sbin/nologin workspace-host
usermod -aG docker workspace-host

# Self-signed TLS; the edge pins the fingerprint printed below.
if [ ! -f "$STATE_DIR/tls.key" ]; then
	openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj "/CN=ytimesy-workspace-host" \
		-keyout "$STATE_DIR/tls.key" -out "$STATE_DIR/tls.crt"
fi
chown -R workspace-host:workspace-host "$STATE_DIR"
chmod 600 "$STATE_DIR/tls.key"
FINGERPRINT=$(openssl x509 -noout -fingerprint -sha256 -in "$STATE_DIR/tls.crt" | cut -d= -f2)
echo "ytimesy-workspace-host tls sha256 fingerprint: $FINGERPRINT" | tee /dev/console

umask 077
cat > /etc/workspace-host.env <<ENV
WORKSPACE_HOST_PUBLIC_KEY=$WORKSPACE_HOST_PUBLIC_KEY
WORKSPACE_HOST_IMAGE=$WORKSPACE_HOST_IMAGE
WORKSPACE_HOST_TLS_CERT=$STATE_DIR/tls.crt
WORKSPACE_HOST_TLS_KEY=$STATE_DIR/tls.key
PORT=8443
${WORKSPACE_HOST_CAPACITY:+WORKSPACE_HOST_CAPACITY=$WORKSPACE_HOST_CAPACITY}
ENV
umask 022

# Containers must not reach the instance metadata service (role credentials);
# the agent's own IMDS polls come from the host and do not pass DOCKER-USER.
cat > /etc/systemd/system/workspace-host.service <<UNIT
[Unit]
Description=ytimesy workspace host agent
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target

[Service]
User=workspace-host
EnvironmentFile=/etc/workspace-host.env
ExecStartPre=+/bin/sh -c 'iptables -C DOCKER-USER -d 169.254.169.254 -j DROP 2>/dev/null || iptables -I DOCKER-USER -d 169.254.169.254 -j DROP'
ExecStart=/usr/bin/node $APP_DIR/infra/workspace-host/server.mjs
# SIGTERM to the agent only: it checkpoints through docker CLI children that
# must outlive the signal. EC2 gives about two minutes after a spot notice.
KillMode=mixed
TimeoutStopSec=110
Restart=always
RestartSec=2
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now workspace-host
echo "ytimesy-workspace-host started on :8443" | tee /dev/console

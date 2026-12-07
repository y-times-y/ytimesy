#!/bin/bash
# cloud-init user data for an Ubuntu 24.04 EC2 workspace host: Docker and gVisor
# (runtime docker) or Firecracker (runtime firecracker, image/host-setup.sh),
# Node 22 and the agent as a systemd service on 127.0.0.1:8443 (TLS), reached
# only through the host's Cloudflare Tunnel. enroll.mjs enrolls on every start
# and downloads the agent. Optional (prepend `export NAME=...`):
# WORKSPACE_HOST_CAPACITY, WORKSPACE_HOST_IMAGE.
set -euo pipefail

WORKSPACE_HOST_EDGE_URL='__WORKSPACE_HOST_EDGE_URL__'
WORKSPACE_HOST_RUNTIME='__WORKSPACE_HOST_RUNTIME__'
WORKSPACE_HOST_CAPACITY="${WORKSPACE_HOST_CAPACITY:-}"
WORKSPACE_HOST_IMAGE="${WORKSPACE_HOST_IMAGE:-ubuntu:24.04}"

APP_DIR=/opt/ytimesy
ENROLL_DIR=/opt/ytimesy-enroll
STATE_DIR=/var/lib/workspace-host
export DEBIAN_FRONTEND=noninteractive

apt-get update
DOCKER_PACKAGES=docker.io
[ "$WORKSPACE_HOST_RUNTIME" = docker ] || DOCKER_PACKAGES=
apt-get install -y --no-install-recommends ca-certificates curl gnupg openssl $DOCKER_PACKAGES iptables git

if [ "$WORKSPACE_HOST_RUNTIME" = docker ]; then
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
fi

# Node 22 for the agent.
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs

# The enrollment program (root only); it downloads the agent into $APP_DIR.
mkdir -p "$APP_DIR" "$STATE_DIR" "$ENROLL_DIR/infra/turn-box" "$ENROLL_DIR/infra/workspace-host"
cat > "$ENROLL_DIR/infra/turn-box/sigv4.mjs" <<'SIGV4'
__SIGV4_MJS__
SIGV4
cat > "$ENROLL_DIR/infra/workspace-host/enroll.mjs" <<'ENROLL'
__ENROLL_MJS__
ENROLL
chmod -R go-rwx "$ENROLL_DIR"

# The service user can drive Docker (root-equivalent on this host, by design:
# the host exists only to run workspaces) but holds nothing else.
id workspace-host >/dev/null 2>&1 || useradd --system --home-dir "$STATE_DIR" --shell /usr/sbin/nologin workspace-host
[ "$WORKSPACE_HOST_RUNTIME" != docker ] || usermod -aG docker workspace-host

# Self-signed TLS between cloudflared and the agent (the tunnel does not
# verify it; every request is still checked by the edge's signature).
if [ ! -f "$STATE_DIR/tls.key" ]; then
	openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj "/CN=ytimesy-workspace-host" \
		-keyout "$STATE_DIR/tls.key" -out "$STATE_DIR/tls.crt"
fi
chown -R workspace-host:workspace-host "$STATE_DIR"
chmod 600 "$STATE_DIR/tls.key"

umask 077
cat > /etc/workspace-host.env <<ENV
WORKSPACE_HOST_EDGE_URL=$WORKSPACE_HOST_EDGE_URL
WORKSPACE_HOST_IMAGE=$WORKSPACE_HOST_IMAGE
WORKSPACE_HOST_TLS_CERT=$STATE_DIR/tls.crt
WORKSPACE_HOST_TLS_KEY=$STATE_DIR/tls.key
PORT=8443
${WORKSPACE_HOST_CAPACITY:+WORKSPACE_HOST_CAPACITY=$WORKSPACE_HOST_CAPACITY}
WORKSPACE_HOST_RUNTIME=$WORKSPACE_HOST_RUNTIME
ENV
[ "$WORKSPACE_HOST_RUNTIME" = docker ] || echo WORKSPACE_HOST_ASG=ytimesy-workspace-host-fc >> /etc/workspace-host.env
umask 022

# Containers must not reach the instance metadata service (role credentials);
# the agent's own IMDS polls come from the host and do not pass DOCKER-USER.
# Docker hosts wait for Docker; Firecracker hosts have none (systemd refuses to start a unit that requires a missing one).
DOCKER_AFTER=''
DOCKER_REQUIRES=''
if [ "$WORKSPACE_HOST_RUNTIME" = docker ]; then
	DOCKER_AFTER='docker.service '
	DOCKER_REQUIRES='Requires=docker.service'
fi
cat > /etc/systemd/system/workspace-host.service <<UNIT
[Unit]
Description=ytimesy workspace host agent
After=${DOCKER_AFTER}network-online.target
$DOCKER_REQUIRES
Wants=network-online.target

[Service]
User=workspace-host
EnvironmentFile=/etc/workspace-host.env
# Written by enroll.mjs (root only, 0600): the edge's public key, the slot
# grant and the heartbeat URL. "-": absent until the first enrollment.
EnvironmentFile=-/etc/workspace-host/agent.env
ExecStartPre=+/bin/sh -c 'iptables -C DOCKER-USER -d 169.254.169.254 -j DROP 2>/dev/null || iptables -I DOCKER-USER -d 169.254.169.254 -j DROP'
# Enroll (a slot, its tunnel, the agent) as root, on every start.
ExecStartPre=+/usr/bin/node $ENROLL_DIR/infra/workspace-host/enroll.mjs
ExecStart=/usr/bin/node $APP_DIR/infra/workspace-host/server.mjs
# Enrolling downloads the agent and installs the tunnel; the 90 s default kills it mid-way, forever.
TimeoutStartSec=900
# Errors also reach the instance console, the only log an operator can read without logging in.
StandardOutput=journal+console
StandardError=journal+console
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

# Firecracker: no Docker. The agent runs as root (taps, firewall, jailer), and image/host-setup.sh runs after enrollment.
if [ "$WORKSPACE_HOST_RUNTIME" != docker ]; then
	mkdir -p /etc/systemd/system/workspace-host.service.d
	cat > /etc/systemd/system/workspace-host.service.d/firecracker.conf <<UNIT
[Unit]
Requires=
[Service]
User=root
OOMPolicy=continue
OOMScoreAdjust=-900
KillMode=process
EnvironmentFile=-/etc/workspace-host/firecracker.env
ExecStartPre=
ExecStartPre=+/usr/bin/node $ENROLL_DIR/infra/workspace-host/enroll.mjs
ExecStartPre=+/bin/bash $APP_DIR/infra/workspace-host/image/host-setup.sh
UNIT
fi

# Logs to CloudWatch (WORKSPACE_HOSTS.logGroup) with the instance role: the
# agent and tunnel journal is copied to a file the CloudWatch agent ships.
cat > /etc/systemd/system/workspace-host-logs.service <<'UNIT'
[Service]
ExecStart=/bin/sh -c 'exec journalctl -f -o short-iso --unit=workspace-host --unit=workspace-host-tunnel >> /var/log/workspace-host.log'
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
printf '/var/log/workspace-host.log {\n daily\n rotate 2\n maxsize 200M\n copytruncate\n}\n' > /etc/logrotate.d/workspace-host
install_log_shipping() {
	curl -fsSL -o /tmp/cw.deb https://amazoncloudwatch-agent.s3.amazonaws.com/ubuntu/$(dpkg --print-architecture)/latest/amazon-cloudwatch-agent.deb && dpkg -i /tmp/cw.deb || return 1
	local f='"file_path":"/var/log/' g='"log_group_name":"/ytimesy/workspace-host","log_stream_name":"{instance_id}'
	echo "{\"logs\":{\"logs_collected\":{\"files\":{\"collect_list\":[{$f""workspace-host.log\",$g\"},{$f""cloud-init-output.log\",$g-boot\"}]}}}}" > /opt/cw.json
	/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c file:/opt/cw.json
}

systemctl daemon-reload
systemctl enable --now workspace-host-logs
install_log_shipping || echo "ytimesy-workspace-host: CloudWatch log shipping could not be installed" | tee /dev/console
systemctl enable --now workspace-host
echo "ytimesy-workspace-host started (enrolled with $WORKSPACE_HOST_EDGE_URL)" | tee /dev/console
#!/bin/bash
# First-boot setup of an origin instance (Ubuntu 24.04 arm64, run as root from
# the launch template's user data; infra/alchemy/src/origin-user-data.ts fills
# the placeholders). The user data holds NO credential and no release: the
# instance role reads its tunnel token, its environment and the pointer to the
# current release from SSM Parameter Store, and the release tarball from S3
# (docs/aws-origin-runbook.md). Installed here:
#   - Node 22 (pinned, checksum verified) and pnpm (npm, pinned)
#   - AWS CLI v2 and cloudflared (Cloudflare's signed apt repository)
#   - ytimesy-origin-edge (src/server/origin/main.ts) and ytimesy-origin-web
#     (.output/server/index.mjs), systemd units on 127.0.0.1 only
#   - ytimesy-origin-cloudflared: the tunnel connector (token from SSM)
#   - ytimesy-origin-update.timer: every minute, apply the release the
#     pointer names (download, verify, install, restart, health check, roll back)
#   - CloudWatch log shipping to the origin log group
set -euo pipefail

REGION='__REGION__'
RELEASE_BUCKET='__RELEASE_BUCKET__'
SSM_PREFIX='__SSM_PREFIX__'
LOG_GROUP='__LOG_GROUP__'
WEB_PORT='__WEB_PORT__'
EDGE_PORT='__EDGE_PORT__'
KEEP_RELEASES='__KEEP_RELEASES__'

NODE_VERSION=22.11.0
PNPM_VERSION=10.20.0
ROOT=/opt/ytimesy
export DEBIAN_FRONTEND=noninteractive

apt-get update -y
apt-get install -y --no-install-recommends ca-certificates curl gnupg unzip xz-utils

# Node 22, from nodejs.org, against its published checksums.
node_archive="node-v${NODE_VERSION}-linux-arm64.tar.xz"
curl -fsSL -o "/tmp/$node_archive" "https://nodejs.org/dist/v${NODE_VERSION}/$node_archive"
curl -fsSL -o /tmp/node-SHASUMS256.txt "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
(cd /tmp && grep " $node_archive\$" node-SHASUMS256.txt | sha256sum -c -)
tar -xJf "/tmp/$node_archive" -C /usr/local --strip-components=1
# pnpm, pinned, from the npm registry. Not corepack: Node 22.11's corepack cannot verify
# pnpm against the registry's rotated signing keys ("Cannot find matching keyid"), which
# stopped the first boot of this server on 2026-12-01.
npm install -g "pnpm@${PNPM_VERSION}"
pnpm --version

# AWS CLI v2 (reads SSM and S3 with the instance role).
curl -fsSL -o /tmp/awscli.zip https://awscli.amazonaws.com/awscli-exe-linux-aarch64.zip
unzip -q -o /tmp/awscli.zip -d /tmp
/tmp/aws/install --update

# cloudflared, from Cloudflare's apt repository.
install -d -m 0755 /usr/share/keyrings
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
	> /etc/apt/sources.list.d/cloudflared.list
apt-get update -y
apt-get install -y cloudflared

useradd --system --home-dir /var/lib/ytimesy-origin --create-home --shell /usr/sbin/nologin ytimesy-origin || true
install -d -m 0755 "$ROOT" "$ROOT/releases"

# The tunnel connector's token: written to tmpfs (root only) each time the unit starts.
cat > /usr/local/sbin/ytimesy-origin-tunnel-env <<'SCRIPT'
#!/bin/bash
set -euo pipefail
export AWS_DEFAULT_REGION='__REGION__'
token=$(aws ssm get-parameter --name '__SSM_PREFIX__/tunnel-token' --with-decryption --query Parameter.Value --output text)
[ -n "$token" ] || { echo "ytimesy-origin: the tunnel token parameter is empty" >&2; exit 1; }
umask 077
printf 'TUNNEL_TOKEN=%s\n' "$token" > /run/ytimesy-cloudflared.env
SCRIPT
chmod 755 /usr/local/sbin/ytimesy-origin-tunnel-env

# Applies the release the pointer names. Idempotent; safe to run every minute.
# A release that fails its health check is rolled back and remembered in
# $ROOT/bad so it is not retried until the pointer changes.
cat > /usr/local/sbin/ytimesy-origin-update <<'SCRIPT'
#!/bin/bash
set -euo pipefail
export AWS_DEFAULT_REGION='__REGION__'
BUCKET='__RELEASE_BUCKET__'
PREFIX='__SSM_PREFIX__'
ROOT=/opt/ytimesy
KEEP='__KEEP_RELEASES__'
# This server's own instance id (IMDSv2), so a rolling release can name it and
# the log says which server a line is about.
imds() {
	local token
	token=$(curl -fsS -m 2 -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' http://169.254.169.254/latest/api/token 2>/dev/null || true)
	curl -fsS -m 2 ${token:+-H "X-aws-ec2-metadata-token: $token"} "http://169.254.169.254/latest/meta-data/$1" 2>/dev/null || true
}
INSTANCE_ID=$(imds instance-id)
log() { echo "ytimesy-origin-update: $* [${INSTANCE_ID:-unknown}]"; }
param() { aws ssm get-parameter --name "$PREFIX/$1" --with-decryption --query Parameter.Value --output text 2>/dev/null || true; }

key=$(param release)
rev=$(param env-rev)
[ -n "$key" ] || { log "no release is published yet"; exit 0; }
want="$key $rev"
[ "$want" != "$(cat "$ROOT/bad" 2>/dev/null || true)" ] || exit 0
if [ "$want" = "$(cat "$ROOT/applied" 2>/dev/null || true)" ] && [ -f /run/ytimesy-origin.env ]; then exit 0; fi

# A blue/green swap (scripts/publish-origin.ts --rolling) writes $PREFIX/rollout:
# comma-separated instance=state pairs. "out" leaves the tunnel, applies the
# release and stays out; every other server keeps serving what it runs and
# waits. When the deploy changes the list (it moves the traffic from one server
# to the other in one step, then writes "*") the waiting servers act at once.
# "*", no parameter, a hold untouched for 30 minutes (a deploy that died) and a
# fresh server (nothing applied yet) all mean: apply now, as before.
rollout=$(param rollout)
if [ -n "$rollout" ] && [ "$rollout" != "*" ]; then
	if [ ! -f "$ROOT/applied" ]; then
		rollout=""
	else
		changed=$(aws ssm get-parameter --name "$PREFIX/rollout" --query Parameter.LastModifiedDate --output text 2>/dev/null || true)
		age=$(node -e 'const t=Date.parse(process.argv[1]);console.log(Number.isNaN(t)?0:Math.floor((Date.now()-t)/1000))' "$changed")
		[ "$age" -le 1800 ] || rollout=""
	fi
fi
# This server's part: out, serve (keep serving what it runs), or all (apply now).
role() {
	local r=$1 item
	if [ -z "$r" ] || [ "$r" = "*" ]; then echo all; return; fi
	for item in ${r//,/ }; do
		if [ "${item%%=*}" = "$INSTANCE_ID" ]; then
			case "${item#*=}" in out | prepare) echo out ;; *) echo serve ;; esac
			return
		fi
	done
	echo serve
}
# Waits (up to 30 minutes) until this server's part is no longer $1.
wait_role_not() {
	local _
	for _ in $(seq 1 900); do
		rollout=$(param rollout)
		[ "$(role "$rollout")" != "$1" ] && return 0
		sleep 2
	done
	return 1
}
part=$(role "$rollout")
if [ "$part" = serve ]; then
	log "keeping the current release while the other server switches"
	wait_role_not serve || { log "gave up waiting for the switch"; exit 0; }
	part=$(role "$rollout")
fi

# Content addressed: releases/<first 32 hex of the tarball's sha256>.tgz
id=$(basename "$key" .tgz)
case "$id" in *[!0-9a-f]* | "") log "refusing release key $key"; exit 1 ;; esac
dir="$ROOT/releases/$id"
if [ ! -d "$dir" ]; then
	log "downloading $key"
	rm -rf "$dir.tmp" && mkdir -p "$dir.tmp"
	aws s3 cp "s3://$BUCKET/$key" /tmp/release.tgz --only-show-errors
	[ "$(sha256sum /tmp/release.tgz | cut -c1-32)" = "$id" ] || { log "checksum mismatch for $key"; rm -f /tmp/release.tgz; exit 1; }
	tar -xzf /tmp/release.tgz -C "$dir.tmp"
	rm -f /tmp/release.tgz
	# Production dependencies of the release's own lockfile, built for this machine.
	(cd "$dir.tmp" && pnpm install --prod --frozen-lockfile --ignore-scripts --reporter=silent)
	mv "$dir.tmp" "$dir"
fi

# The environment: one SecureString per variable under $PREFIX/env/.
umask 077
aws ssm get-parameters-by-path --path "$PREFIX/env/" --recursive --with-decryption --output json \
	| node -e '
const { Parameters = [] } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const prefix = process.argv[1];
const lines = Parameters.map((p) => {
	const name = p.Name.slice(prefix.length);
	if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error("unusable parameter name " + name);
	return name + "=" + JSON.stringify(p.Value);
});
process.stdout.write(lines.join("\n") + "\n");
' "$PREFIX/env/" > /run/ytimesy-origin.env.new
mv /run/ytimesy-origin.env.new /run/ytimesy-origin.env
# Earlier releases' client files, newest first, for a page that is still on the
# build the users just left (or already on the next one) during a switch.
fallback=""
for old_release in $(ls -1dt "$ROOT"/releases/*/ 2>/dev/null); do
	[ "${old_release%/}" = "$dir" ] && continue
	[ -d "${old_release}output/public" ] && fallback="${fallback:+$fallback:}${old_release}output/public"
done
{
	printf 'BUILD_ID=%s\n' "$id"
	printf 'YTIMESY_PUBLIC_FALLBACK_DIRS=%s\n' "$fallback"
} > /run/ytimesy-origin-build.env
umask 022

# Both servers share one tunnel, which spreads requests across them. A server
# told to go "out" steps out of the tunnel first (cloudflared finishes what it
# is serving), so the other takes every request while this one restarts, and it
# rejoins when the deploy says so (or at once if the release fails). Never
# otherwise: with one server, leaving the tunnel would take the site down.
drained=0
rejoin() {
	if [ "$drained" = 1 ]; then
		systemctl start ytimesy-origin-cloudflared || true
		drained=0
		log "rejoined the tunnel"
	fi
}
trap rejoin EXIT
if [ "$part" = out ]; then
	systemctl stop ytimesy-origin-cloudflared && drained=1
	log "left the tunnel for the restart"
	sleep 5
fi

previous=$(readlink "$ROOT/current" 2>/dev/null || true)
ln -sfn "$dir" "$ROOT/current.new" && mv -T "$ROOT/current.new" "$ROOT/current"
log "restarting on $id"
systemctl restart ytimesy-origin-edge ytimesy-origin-web

healthy() {
	for _ in $(seq 1 60); do
		if curl -fsS "http://127.0.0.1:__EDGE_PORT__/healthz" >/dev/null 2>&1 && curl -fsS "http://127.0.0.1:__WEB_PORT__/healthz" >/dev/null 2>&1; then return 0; fi
		sleep 1
	done
	return 1
}
if healthy; then
	echo "$want" > "$ROOT/applied"
	log "release $id is healthy"
	if [ "$part" = out ]; then
		wait_role_not out || log "gave up waiting; rejoining"
	fi
	rejoin
	ls -1dt "$ROOT"/releases/*/ | tail -n +$((KEEP + 1)) | while read -r old; do
		[ "${old%/}" = "$(readlink "$ROOT/current")" ] || rm -rf "$old"
	done
	exit 0
fi

log "release $id failed its health check"
echo "$want" > "$ROOT/bad"
if [ -n "$previous" ] && [ "$previous" != "$dir" ] && [ -d "$previous" ]; then
	ln -sfn "$previous" "$ROOT/current.new" && mv -T "$ROOT/current.new" "$ROOT/current"
	systemctl restart ytimesy-origin-edge ytimesy-origin-web
	log "rolled back to $(basename "$previous")"
fi
rejoin
exit 1
SCRIPT
chmod 755 /usr/local/sbin/ytimesy-origin-update

cat > /etc/systemd/system/ytimesy-origin-edge.service <<'UNIT'
[Unit]
Description=ytimesy origin (box sockets, Claude relay, git)
After=network-online.target
Wants=network-online.target
ConditionPathExists=/opt/ytimesy/current

[Service]
User=ytimesy-origin
WorkingDirectory=/opt/ytimesy/current
EnvironmentFile=/run/ytimesy-origin.env
EnvironmentFile=-/run/ytimesy-origin-build.env
Environment=ORIGIN_HOST=127.0.0.1
Environment=ORIGIN_PORT=__EDGE_PORT__
Environment=NODE_OPTIONS=--max-old-space-size=1024
ExecStart=/usr/local/bin/node /opt/ytimesy/current/origin.mjs
# SIGTERM drains: /healthz turns 503, requests finish (ORIGIN_DRAIN_MS, 15 s by default).
KillSignal=SIGTERM
TimeoutStopSec=30
Restart=always
RestartSec=3
NoNewPrivileges=yes
ProtectSystem=full
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/ytimesy-origin-web.service <<'UNIT'
[Unit]
Description=ytimesy web app (Node server)
After=network-online.target
Wants=network-online.target
ConditionPathExists=/opt/ytimesy/current

[Service]
User=ytimesy-origin
WorkingDirectory=/opt/ytimesy/current
EnvironmentFile=/run/ytimesy-origin.env
EnvironmentFile=-/run/ytimesy-origin-build.env
Environment=HOST=127.0.0.1
Environment=PORT=__WEB_PORT__
Environment=NODE_OPTIONS=--max-old-space-size=1536
# YTIMESY_WEB_PROCESSES (from the environment file above; unset = 1) makes this one
# unit a Node cluster: a primary plus that many workers sharing the port. NODE_OPTIONS
# applies to each worker. systemd sends SIGTERM to the whole group; the workers drain.
ExecStart=/usr/local/bin/node /opt/ytimesy/current/output/server/index.mjs
KillSignal=SIGTERM
TimeoutStopSec=30
Restart=always
RestartSec=3
NoNewPrivileges=yes
ProtectSystem=full
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/ytimesy-origin-cloudflared.service <<'UNIT'
[Unit]
Description=ytimesy origin tunnel connector
After=network-online.target
Wants=network-online.target

[Service]
DynamicUser=yes
ExecStartPre=+/usr/local/sbin/ytimesy-origin-tunnel-env
# Optional ("-"): systemd reads it before the pre-start step that writes it exists on a fresh
# boot, and a missing file otherwise fails the unit before that step can run.
EnvironmentFile=-/run/ytimesy-cloudflared.env
ExecStart=/usr/bin/cloudflared --no-autoupdate tunnel run
Restart=always
RestartSec=5
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/ytimesy-origin-update.service <<'UNIT'
[Unit]
Description=ytimesy origin release update
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/ytimesy-origin-update
TimeoutStartSec=900
UNIT

cat > /etc/systemd/system/ytimesy-origin-update.timer <<'UNIT'
[Unit]
Description=Apply the current ytimesy origin release, every minute

[Timer]
OnBootSec=5
OnUnitActiveSec=60
AccuracySec=5

[Install]
WantedBy=timers.target
UNIT

# Logs to CloudWatch (the origin log group) with the instance role: the
# journal of these units is copied to a file the CloudWatch agent ships.
cat > /etc/systemd/system/ytimesy-origin-logs.service <<'UNIT'
[Service]
ExecStart=/bin/sh -c 'exec journalctl -f -o short-iso --unit=ytimesy-origin-edge --unit=ytimesy-origin-web --unit=ytimesy-origin-cloudflared --unit=ytimesy-origin-update >> /var/log/ytimesy-origin.log'
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
printf '/var/log/ytimesy-origin.log {\n daily\n rotate 2\n maxsize 200M\n copytruncate\n}\n' > /etc/logrotate.d/ytimesy-origin
install_log_shipping() {
	curl -fsSL -o /tmp/cw.deb https://amazoncloudwatch-agent.s3.amazonaws.com/ubuntu/arm64/latest/amazon-cloudwatch-agent.deb && dpkg -i /tmp/cw.deb || return 1
	local f='"file_path":"/var/log/' g="\"log_group_name\":\"$LOG_GROUP\",\"log_stream_name\":\"{instance_id}"
	echo "{\"logs\":{\"logs_collected\":{\"files\":{\"collect_list\":[{$f""ytimesy-origin.log\",$g\"},{$f""cloud-init-output.log\",$g-boot\"}]}}}}" > /opt/cw.json
	/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c file:/opt/cw.json
}

systemctl daemon-reload
systemctl enable --now ytimesy-origin-logs
install_log_shipping || echo "ytimesy-origin: CloudWatch log shipping could not be installed" | tee /dev/console
# The edge and web units start when the update first finds a release
# (ConditionPathExists on /opt/ytimesy/current); the tunnel starts now.
systemctl enable ytimesy-origin-edge ytimesy-origin-web
systemctl enable --now ytimesy-origin-cloudflared
systemctl enable --now ytimesy-origin-update.timer
echo "ytimesy-origin booted (region $REGION, ports $WEB_PORT and $EDGE_PORT)" | tee /dev/console

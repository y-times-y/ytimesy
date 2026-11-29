// Runs as root before the agent starts (and again whenever it restarts):
// proves this instance's role to the edge (an STS GetCallerIdentity request
// signed with the role's short-lived IMDSv2 keys, under the workspace host
// audience), receives a tunnel slot, the edge's public key and a slot grant,
// downloads the agent and runs cloudflared for the slot. Nothing secret is
// baked into the image or user data. user-data.sh embeds this file.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { signStsRequest } from "../turn-box/sigv4.mjs";

export const WORKSPACE_HOST_AUDIENCE = "ytimesy-workspace-host-edge";
const IMDS = "http://169.254.169.254";
const TUNNEL_UNIT = "workspace-host-tunnel";
const KEYRING = "/usr/share/keyrings/cloudflare-public-v2.gpg";

export const DEFAULT_PATHS = {
	app: "/opt/ytimesy",
	agentEnv: "/etc/workspace-host/agent.env",
	tunnelEnv: "/etc/workspace-host/tunnel.env",
	publicKey: "/etc/workspace-host/edge-public-key",
	tunnelUnit: `/etc/systemd/system/${TUNNEL_UNIT}.service`,
	download: "/var/lib/workspace-host/bundle.tar.gz",
};

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const runCommand = (command, args) =>
	new Promise((resolve, reject) =>
		execFile(command, args, { maxBuffer: 16 * 1024 * 1024 }, (error) => (error ? reject(error) : resolve())),
	);

/** Root-only (0600): what systemd reads as root for the agent and the tunnel. */
function writePrivate(path, content) {
	writeFileSync(path, "", { mode: 0o600 });
	// An existing file keeps its mode on write: narrow it before the content goes in.
	chmodSync(path, 0o600);
	writeFileSync(path, content);
}

async function signedIdentity(fetcher, now) {
	const token = await (
		await fetcher(`${IMDS}/latest/api/token`, {
			method: "PUT",
			headers: { "x-aws-ec2-metadata-token-ttl-seconds": "300" },
			signal: AbortSignal.timeout(5000),
		})
	).text();
	const metadata = async (path) => {
		const response = await fetcher(`${IMDS}/latest/meta-data/${path}`, {
			headers: { "x-aws-ec2-metadata-token": token },
			signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) throw new Error(`metadata ${path}: ${response.status}`);
		return response.text();
	};
	const role = (await metadata("iam/security-credentials/")).trim().split("\n")[0];
	const credentials = JSON.parse(await metadata(`iam/security-credentials/${role}`));
	return signStsRequest({
		accessKeyId: credentials.AccessKeyId,
		secretAccessKey: credentials.SecretAccessKey,
		token: credentials.Token,
		stamp: now().toISOString().replace(/[-:]|\.\d{3}/g, ""),
		audience: WORKSPACE_HOST_AUDIENCE,
	});
}

async function withRetry(label, { retries, retryMs, log }, run) {
	for (let attempt = 1; ; attempt++) {
		try {
			return await run();
		} catch (error) {
			if (attempt >= retries) throw error;
			log.error(`${label} failed (${error.message}); retrying`);
			await new Promise((resolve) => setTimeout(resolve, retryMs * attempt));
		}
	}
}

async function jsonFrom(response, what) {
	if (!response.ok) throw new Error(`${what} answered ${response.status}`);
	return response.json();
}

/** On the edge's own origin only: the grant must never go anywhere else. */
function onEdge(edgeUrl, url) {
	if (typeof url !== "string" || new URL(url).origin !== new URL(edgeUrl).origin)
		throw new Error(`the edge named a link off the edge: ${url}`);
	return url;
}

async function installCloudflared(run) {
	try {
		await run("sh", ["-c", "command -v cloudflared"]);
		return;
	} catch {}
	// Cloudflare's apt repository (https://pkg.cloudflare.com).
	await run("sh", ["-c", `curl -fsSL https://pkg.cloudflare.com/cloudflare-public-v2.gpg -o ${KEYRING}`]);
	await run("sh", [
		"-c",
		`echo 'deb [signed-by=${KEYRING}] https://pkg.cloudflare.com/cloudflared any main' > /etc/apt/sources.list.d/cloudflared.list`,
	]);
	await run("apt-get", ["update"]);
	await run("apt-get", ["install", "-y", "cloudflared"]);
}

function tunnelUnit(tunnelEnv) {
	return `[Unit]
Description=ytimesy workspace host tunnel (Cloudflare)
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=${tunnelEnv}
ExecStart=/usr/bin/cloudflared --no-autoupdate tunnel run
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
`;
}

/** Enrolls, installs the agent bundle and starts the slot's tunnel; answers the slot it got. */
export async function enrollWorkspaceHost({
	edgeUrl,
	fetcher = fetch,
	paths = DEFAULT_PATHS,
	run = runCommand,
	now = () => new Date(),
	retries = 8,
	retryMs = 5000,
	log = console,
}) {
	if (!/^https:\/\/[^/\s]+$/.test(edgeUrl ?? "")) throw new Error("WORKSPACE_HOST_EDGE_URL must be the edge's https origin.");
	const retry = { retries, retryMs, log };
	const enrolled = await withRetry("enroll", retry, async () =>
		jsonFrom(
			await fetcher(`${edgeUrl}/host/v1/enroll`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ headers: await signedIdentity(fetcher, now) }),
				signal: AbortSignal.timeout(20000),
			}),
			"the edge",
		),
	);
	const authorization = { authorization: `Bearer ${enrolled.grant}` };
	const bundleUrl = onEdge(edgeUrl, enrolled.bundleUrl);
	const heartbeatUrl = onEdge(edgeUrl, enrolled.heartbeatUrl);
	const bundle = await withRetry("bundle", retry, async () =>
		jsonFrom(await fetcher(bundleUrl, { headers: authorization, signal: AbortSignal.timeout(20000) }), "the edge"),
	);
	const archive = await withRetry("download", retry, async () => {
		const response = await fetcher(bundle.url, { signal: AbortSignal.timeout(120000) });
		if (!response.ok) throw new Error(`storage answered ${response.status}`);
		const bytes = Buffer.from(await response.arrayBuffer());
		if (sha256(bytes) !== bundle.sha256) throw new Error("the downloaded agent does not match its checksum");
		return bytes;
	});

	mkdirSync(paths.app, { recursive: true });
	for (const file of [paths.download, paths.agentEnv, paths.tunnelEnv, paths.publicKey, paths.tunnelUnit])
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	writeFileSync(paths.download, archive);
	await run("tar", ["-xzf", paths.download, "-C", paths.app]);

	writePrivate(paths.publicKey, `${enrolled.edgePublicKey}\n`);
	writePrivate(
		paths.agentEnv,
		[
			`WORKSPACE_HOST_PUBLIC_KEY=${enrolled.edgePublicKey}`,
			`WORKSPACE_HOST_ID=${enrolled.hostId}`,
			`WORKSPACE_HOST_SLOT=${enrolled.slot}`,
			`WORKSPACE_HOST_HEARTBEAT_URL=${heartbeatUrl}`,
			`WORKSPACE_HOST_GRANT=${enrolled.grant}`,
			`WORKSPACE_HOST_BUNDLE_VERSION=${bundle.version}`,
			// Reached only through the tunnel, never from the network.
			"WORKSPACE_HOST_LISTEN=127.0.0.1",
			"",
		].join("\n"),
	);
	const tunnelEnv = `TUNNEL_TOKEN=${enrolled.tunnelToken}\n`;
	const tokenChanged = !existsSync(paths.tunnelEnv) || readFileSync(paths.tunnelEnv, "utf8") !== tunnelEnv;
	writePrivate(paths.tunnelEnv, tunnelEnv);

	await installCloudflared(run);
	writeFileSync(paths.tunnelUnit, tunnelUnit(paths.tunnelEnv), { mode: 0o644 });
	await run("systemctl", ["daemon-reload"]);
	await run("systemctl", ["enable", TUNNEL_UNIT]);
	await run("systemctl", [tokenChanged ? "restart" : "start", TUNNEL_UNIT]);
	log.log(`enrolled host ${enrolled.hostId} in slot ${enrolled.slot} (${enrolled.hostname}), agent ${bundle.version}`);
	return { hostId: enrolled.hostId, slot: enrolled.slot, version: bundle.version };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	enrollWorkspaceHost({ edgeUrl: process.env.WORKSPACE_HOST_EDGE_URL }).catch((error) => {
		console.error(`workspace host enrollment failed: ${error?.stack ?? error}`);
		process.exit(1);
	});
}

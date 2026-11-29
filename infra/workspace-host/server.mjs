// The workspace host agent ("workspace host v1"): runs on an EC2 host and
// serves the edge one Docker container per workspace. It holds no production
// secrets, only the edge's Ed25519 public key (WORKSPACE_HOST_PUBLIC_KEY);
// every request, /health included, is signed exactly like the Claude runner
// box's (runnerSignedMaterial). Git tokens arrive per request and live only in
// memory. README.md has the protocol.
import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { totalmem } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { verify } from "node:crypto";
import { runnerPublicKey, runnerSignedMaterial } from "../claude-runner-box/server.mjs";
import {
	WorkspaceError,
	createWorkspaces,
	defaultCapacity,
	detectRuntime,
	dockerCli,
	ensureBaseImage,
	isWorkspaceId,
	parseCheckpointRequest,
	parseCreateRequest,
	parseExecRequest,
	parseReadRequest,
	parseWriteRequest,
} from "./workspaces.mjs";

export const VERSION = "workspace-host-v1/1.0.0";
export const EXPIRY_HEADER = "x-ytimesy-delivery-expires";
export const NONCE_HEADER = "x-ytimesy-runner-nonce";
export const ED25519_HEADER = "x-ytimesy-runner-signature-ed25519";
export const MAX_REQUEST_AGE_MS = 5 * 60_000;
/** Allowance for the edge's clock running ahead of this host's. */
export const CLOCK_SKEW_MS = 30_000;
const MAX_BODY_BYTES = 64 * 1024 * 1024;

/** Single-use nonces, each kept until its request expires. */
export function createNonceCache() {
	const seen = new Map();
	return {
		claim(nonce, expires, at) {
			for (const [key, until] of seen) if (until <= at) seen.delete(key);
			if (seen.has(nonce)) return false;
			seen.set(nonce, expires);
			return true;
		},
		get size() {
			return seen.size;
		},
	};
}

/** Null when the request carries a valid, fresh, first-use edge signature; otherwise why not. */
export function edgeSignatureProblem({ key, nonces, method, target, headers, body, at }) {
	const expires = headers[EXPIRY_HEADER] ?? "";
	const nonce = headers[NONCE_HEADER] ?? "";
	const signature = headers[ED25519_HEADER] ?? "";
	if (!/^\d{13}$/.test(expires)) return "missing expiry";
	if (Number(expires) <= at) return "expired";
	if (Number(expires) > at + MAX_REQUEST_AGE_MS + CLOCK_SKEW_MS) return "expiry too far ahead";
	if (!/^[0-9a-f]{32}$/.test(nonce)) return "missing nonce";
	// The edge sends base64url (runnerRequestEd25519Signature); padded base64 is accepted too.
	if (!/^[A-Za-z0-9+/_-]{86}(==)?$/.test(signature)) return "missing signature";
	const material = runnerSignedMaterial(method, target, expires, nonce, body);
	if (!verify(null, Buffer.from(material), key, Buffer.from(signature, "base64"))) return "bad signature";
	if (!nonces.claim(nonce, Number(expires), at)) return "replayed nonce";
	return null;
}

const readBody = async (request) => {
	const chunks = [];
	let size = 0;
	for await (const chunk of request) {
		size += chunk.length;
		if (size > MAX_BODY_BYTES) throw new WorkspaceError(413, "request too large");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
};

const parseJson = (body) => {
	if (body.length === 0) return {};
	try {
		return JSON.parse(body.toString("utf8"));
	} catch {
		throw new WorkspaceError(400, "body is not JSON");
	}
};

const workspaceId = (id) => {
	if (!isWorkspaceId(id)) throw new WorkspaceError(400, "id must match ^[a-z0-9-]{8,64}$");
	return id;
};

/** The protocol's routes: [method, path pattern, handler(workspaces, input, id)]. */
const ROUTES = [
	["GET", /^\/health$/, async (w) => ({ ok: true, version: VERSION, ...(await w.health()) })],
	["POST", /^\/v1\/workspaces$/, (w, input) => w.create(parseCreateRequest(input)), 201],
	["GET", /^\/v1\/workspaces\/([^/]+)$/, (w, _input, id) => w.describe(id)],
	["DELETE", /^\/v1\/workspaces\/([^/]+)$/, (w, _input, id) => w.remove(id)],
	["POST", /^\/v1\/workspaces\/([^/]+)\/exec$/, (w, input, id) => w.exec(id, parseExecRequest(input))],
	["POST", /^\/v1\/workspaces\/([^/]+)\/read$/, (w, input, id) => w.read(id, parseReadRequest(input))],
	["POST", /^\/v1\/workspaces\/([^/]+)\/write$/, (w, input, id) => w.write(id, parseWriteRequest(input))],
	["POST", /^\/v1\/workspaces\/([^/]+)\/checkpoint$/, (w, input, id) => w.checkpoint(id, parseCheckpointRequest(input))],
	["POST", /^\/v1\/workspaces\/([^/]+)\/pause$/, (w, _input, id) => w.pause(id)],
	["POST", /^\/v1\/workspaces\/([^/]+)\/resume$/, (w, _input, id) => w.resume(id)],
	["POST", /^\/v1\/workspaces\/([^/]+)\/fork$/, (w, input, id) => w.fork(id, workspaceId(input?.newId)), 201],
];

/** The HTTP(S) server; `workspaces` is createWorkspaces(...) or a test double. */
export function createWorkspaceHostServer({ publicKey, workspaces, now = Date.now, tls, log = console }) {
	const key = runnerPublicKey(publicKey);
	const nonces = createNonceCache();
	const handle = async (request, response) => {
		const reply = (status, value) => {
			response.writeHead(status, { "content-type": "application/json" });
			response.end(JSON.stringify(value));
		};
		try {
			const body = await readBody(request);
			const target = request.url ?? "";
			const problem = edgeSignatureProblem({ key, nonces, method: request.method, target, headers: request.headers, body, at: now() });
			if (problem) return reply(403, { error: `forbidden: ${problem}` });
			const path = new URL(target, "http://host").pathname;
			const route = ROUTES.find(([method, pattern]) => method === request.method && pattern.test(path));
			if (!route) {
				const known = ROUTES.some(([, pattern]) => pattern.test(path));
				return reply(known ? 405 : 404, { error: known ? "method not allowed" : "not found" });
			}
			const [, pattern, handler, status = 200] = route;
			const id = pattern.exec(path)[1];
			const input = parseJson(body);
			return reply(status, await handler(workspaces, input, id === undefined ? undefined : workspaceId(id)));
		} catch (error) {
			if (error instanceof WorkspaceError) return reply(error.status, { error: error.message });
			log.error(JSON.stringify({ level: "error", message: "Workspace host request failed", error: String(error?.stack ?? error) }));
			return reply(500, { error: "internal error" });
		}
	};
	return tls ? createHttpsServer(tls, handle) : createHttpServer(handle);
}

export const HEARTBEAT_EVERY_MS = 15_000;

/**
 * Tells the edge every 15 s that this host is alive and how full it is
 * (POST /host/v1/heartbeat with the slot grant enrollment gave), and keeps a
 * renewed grant. A 401 or 403 means the host lost its slot: onRejected.
 */
export function startHeartbeats({ url, grant, workspaces, fetcher = fetch, intervalMs = HEARTBEAT_EVERY_MS, onRejected, log = console, start = true }) {
	let current = grant;
	const beat = async () => {
		try {
			const { capacity, freeSlots } = await workspaces.health();
			const response = await fetcher(url, {
				method: "POST",
				headers: { authorization: `Bearer ${current}`, "content-type": "application/json" },
				body: JSON.stringify({ capacity, freeSlots, version: VERSION }),
				signal: AbortSignal.timeout(10_000),
			});
			if (response.status === 401 || response.status === 403) return onRejected(response.status);
			if (!response.ok) throw new Error(`edge answered ${response.status}`);
			const answer = await response.json();
			if (typeof answer?.grant === "string") current = answer.grant;
		} catch (error) {
			log.warn(JSON.stringify({ level: "warn", message: "Heartbeat failed", error: String(error) }));
		}
	};
	const timer = start ? setInterval(beat, intervalMs) : undefined;
	timer?.unref?.();
	if (start) beat();
	return { beat, stop: () => clearInterval(timer) };
}

const IMDS = "http://169.254.169.254/latest";

/**
 * Calls `onNotice` once when EC2 posts a spot interruption notice. Does
 * nothing (resolves false) when IMDS does not answer, so it is safe off EC2.
 */
export async function watchSpotInterruption({ onNotice, fetcher = fetch, intervalMs = 5_000, log = console }) {
	const token = async () => {
		const response = await fetcher(`${IMDS}/api/token`, {
			method: "PUT",
			headers: { "x-aws-ec2-metadata-token-ttl-seconds": "21600" },
			signal: AbortSignal.timeout(1_000),
		});
		if (!response.ok) throw new Error(`IMDS token ${response.status}`);
		return response.text();
	};
	let current;
	try {
		current = await token();
	} catch {
		return false;
	}
	const timer = setInterval(async () => {
		try {
			let response = await fetcher(`${IMDS}/meta-data/spot/instance-action`, {
				headers: { "x-aws-ec2-metadata-token": current },
				signal: AbortSignal.timeout(2_000),
			});
			if (response.status === 401) {
				current = await token();
				response = await fetcher(`${IMDS}/meta-data/spot/instance-action`, {
					headers: { "x-aws-ec2-metadata-token": current },
					signal: AbortSignal.timeout(2_000),
				});
			}
			if (response.status === 200) {
				clearInterval(timer);
				onNotice(await response.text());
			}
		} catch (error) {
			log.warn(JSON.stringify({ level: "warn", message: "Spot notice poll failed", error: String(error) }));
		}
	}, intervalMs);
	timer.unref?.();
	return true;
}

/** Stops taking requests, checkpoints the workspaces that have a remote, then exits. */
export function shutdownOnce({ server, workspaces, exit = process.exit, log = console }) {
	let started = false;
	return async (reason) => {
		if (started) return;
		started = true;
		log.log(JSON.stringify({ level: "info", message: "Workspace host shutting down", reason }));
		server.close();
		const results = await workspaces.checkpointAll();
		log.log(JSON.stringify({ level: "info", message: "Shutdown checkpoints", results }));
		exit(0);
	};
}

async function main() {
	const publicKey = process.env.WORKSPACE_HOST_PUBLIC_KEY ?? "";
	if (!publicKey) throw new Error("WORKSPACE_HOST_PUBLIC_KEY is required.");
	const directory = dirname(fileURLToPath(import.meta.url));
	const runtime = await detectRuntime(dockerCli);
	await ensureBaseImage(dockerCli, { directory, baseImage: process.env.WORKSPACE_HOST_IMAGE || "ubuntu:24.04" });
	const capacity = process.env.WORKSPACE_HOST_CAPACITY ? Number(process.env.WORKSPACE_HOST_CAPACITY) : defaultCapacity(totalmem());
	const workspaces = createWorkspaces({ runtime, capacity, diskQuota: process.env.WORKSPACE_HOST_DISK_QUOTA === "1" });
	const certificate = process.env.WORKSPACE_HOST_TLS_CERT;
	const tls = certificate ? { cert: readFileSync(certificate), key: readFileSync(process.env.WORKSPACE_HOST_TLS_KEY ?? "") } : undefined;
	const server = createWorkspaceHostServer({ publicKey, workspaces, tls });
	const port = Number(process.env.PORT ?? 8443);
	// Without TLS, tokens in request bodies would cross the network in clear: stay on loopback.
	const host = process.env.WORKSPACE_HOST_LISTEN ?? (tls ? "0.0.0.0" : "127.0.0.1");
	server.listen(port, host, () =>
		console.log(JSON.stringify({ level: "info", message: "Workspace host listening", host, port, tls: Boolean(tls), runtime, capacity })),
	);
	const shutdown = shutdownOnce({ server, workspaces });
	process.once("SIGTERM", () => shutdown("SIGTERM"));
	process.once("SIGINT", () => shutdown("SIGINT"));
	// Enrolled hosts (enroll.mjs wrote these): a host that lost its slot exits,
	// and systemd's restart enrolls it again (workspaces keep running in Docker).
	if (process.env.WORKSPACE_HOST_HEARTBEAT_URL && process.env.WORKSPACE_HOST_GRANT)
		startHeartbeats({
			url: process.env.WORKSPACE_HOST_HEARTBEAT_URL,
			grant: process.env.WORKSPACE_HOST_GRANT,
			workspaces,
			onRejected: (status) => {
				console.error(JSON.stringify({ level: "error", message: "The edge refused this host's heartbeat; enrolling again", status }));
				process.exit(1);
			},
		});
	await watchSpotInterruption({ onNotice: (notice) => shutdown(`spot interruption ${notice}`) });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(JSON.stringify({ level: "error", message: "Workspace host failed to start", error: String(error?.stack ?? error) }));
		process.exit(1);
	});
}

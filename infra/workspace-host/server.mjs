// The workspace host agent ("workspace host v1.1"): runs on an EC2 host and
// serves the edge one Docker container per workspace. It holds no production
// secrets, only the edge's Ed25519 public key (WORKSPACE_HOST_PUBLIC_KEY);
// every request, /health and WebSocket upgrades included, is signed exactly
// like the Claude runner box's (runnerSignedMaterial). Git tokens arrive per
// request and live only in memory. README.md has the protocol.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { totalmem } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { verify } from "node:crypto";
import { runnerPublicKey, runnerSignedMaterial } from "../claude-runner-box/server.mjs";
import { WebSocket } from "ws";
import { autoscalingClient, createScaler, instanceRoleCredentials } from "./scaler.mjs";
import { backendKind } from "./backend.mjs";
import { createFirecrackerBackendFromEnv } from "./firecracker.mjs";
import { startMemoryTelemetry } from "./firecracker-telemetry.mjs";
import { createRepoCache } from "./repo-cache.mjs";
import { acceptWebSocket, rejectUpgrade } from "./websocket.mjs";
import {
	WorkspaceError,
	isProxyPort,
	parsePtyRequest,
	createDockerBackend,
	createWorkspaces,
	defaultCapacity,
	detectRuntime,
	dockerCli,
	ensureBaseImage,
	isWorkspaceId,
	parseCheckpointRequest,
	parseCreateRequest,
	parseExecRequest,
	parseSnapshotRequest,
	parseReadRequest,
	parseWriteRequest,
} from "./workspaces.mjs";

export const VERSION = "workspace-host-v1/1.2.0";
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
	["POST", /^\/v1\/workspaces\/([^/]+)\/snapshot$/, (w, input, id) => w.snapshot(id, parseSnapshotRequest(input)), 201],
	["GET", /^\/v1\/templates$/, (w) => w.templates()],
	["DELETE", /^\/v1\/templates\/([^/]+)$/, (w, _input, name) => w.removeTemplate(name)],
];

const INTERACTIVE = /^\/v1\/workspaces\/([^/?]+)\/(pty|http)(?:\/([^/?]*))?([^?]*)(\?.*)?$/;

/**
 * v1.1's streaming routes: `{kind:"pty", id}` or `{kind:"http", id, port,
 * path}` (path keeps the query); null for any other target. Throws a 400 for
 * a bad id or port.
 */
export function parseInteractiveRoute(target) {
	const match = INTERACTIVE.exec(target);
	if (!match) return null;
	const [, id, kind, port, rest, query = ""] = match;
	if (kind === "pty" && (port !== undefined || rest)) return null;
	workspaceId(id);
	if (kind === "pty") return { kind, id };
	if (!/^\d{1,5}$/.test(port ?? "") || !isProxyPort(Number(port))) throw new WorkspaceError(400, "port must be 80, 443 or in [1024, 65535]");
	return { kind, id, port: Number(port), path: `${rest || "/"}${query}` };
}

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authorization", "proxy-authenticate", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "host"]);
const FORWARDED_HOST_HEADER = "x-ytimesy-forwarded-host";
const isHostHeader = (value) => typeof value === "string" && /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(value);

/**
 * The headers a workspace server sees: no hop-by-hop or signing headers, and
 * the browser's host (the edge's preview hostname, sent as
 * x-ytimesy-forwarded-host) as Host when it is a plain host name.
 */
export function proxyRequestHeaders(headers, defaultHost) {
	const named = new Set(String(headers.connection ?? "").split(",").map((name) => name.trim().toLowerCase()));
	const forwarded = headers[FORWARDED_HOST_HEADER];
	const result = {};
	for (const [name, value] of Object.entries(headers)) {
		if (HOP_BY_HOP.has(name) || named.has(name) || name.startsWith("x-ytimesy-") || value === undefined) continue;
		result[name] = value;
	}
	if (!isHostHeader(forwarded)) return { ...result, host: defaultHost };
	return { ...result, host: forwarded, "x-forwarded-host": forwarded, "x-forwarded-proto": "https" };
}

const rawRequestHead = (method, path, headers) => {
	const lines = [`${method} ${path} HTTP/1.1`];
	for (const [name, value] of Object.entries(headers)) for (const one of [value].flat()) lines.push(`${name}: ${one}`);
	return `${lines.join("\r\n")}\r\n\r\n`;
};

/** Text frames that are a resize ({type:"resize", cols, rows}); anything else is input. */
const ptyControl = (data) => {
	try {
		const value = JSON.parse(data.toString("utf8"));
		if (value?.type === "resize" && Number.isInteger(value.cols) && Number.isInteger(value.rows) && value.cols > 0 && value.rows > 0)
			return { cols: Math.min(value.cols, 1000), rows: Math.min(value.rows, 1000) };
	} catch {}
	return null;
};

/** The HTTP(S) server; `workspaces` is createWorkspaces(...) or a test double. */
export function createWorkspaceHostServer({ publicKey, workspaces, now = Date.now, tls, log = console }) {
	const key = runnerPublicKey(publicKey);
	const nonces = createNonceCache();
	const logFailure = (message, error) =>
		log.error(JSON.stringify({ level: "error", message, error: String(error?.stack ?? error) }));
	/** Streamed bodies are not hashed: the signature covers method, target, expiry and nonce, over an empty body. */
	const streamProblem = (request) =>
		edgeSignatureProblem({ key, nonces, method: request.method, target: request.url ?? "", headers: request.headers, body: Buffer.alloc(0), at: now() });

	const proxyHttp = async (request, response, route) => {
		const upstreamSocket = await workspaces.connectPort(route.id, route.port);
		const upstream = httpRequest({
			createConnection: () => upstreamSocket,
			method: request.method,
			path: route.path,
			headers: proxyRequestHeaders(request.headers, `localhost:${route.port}`),
		});
		upstream.on("response", (answer) => {
			const headers = { ...answer.headers };
			for (const name of ["connection", "keep-alive", "transfer-encoding"]) delete headers[name];
			response.writeHead(answer.statusCode ?? 502, headers);
			answer.pipe(response);
		});
		upstream.on("error", (error) => {
			if (!response.headersSent) {
				response.writeHead(502, { "content-type": "application/json" });
				response.end(JSON.stringify({ error: `the workspace port did not answer (${error.code ?? error.message})` }));
			} else response.destroy();
		});
		response.on("close", () => upstreamSocket.destroy());
		request.pipe(upstream);
	};

	const openPtySocket = async (request, socket, head, route) => {
		const ptyRequest = parsePtyRequest(new URL(request.url ?? "", "http://host").searchParams);
		const pty = await workspaces.openPty(route.id, ptyRequest);
		const connection = acceptWebSocket(request, socket, head);
		if (!connection) return void pty.close();
		// ws handles protocol errors and their close frames; the close listener owns PTY cleanup.
		connection.on("error", () => {});
		pty.output.on("data", (bytes) => {
			if (connection.readyState === WebSocket.OPEN) connection.send(bytes, { binary: true });
		});
		connection.on("message", (data, binary) => {
			const resize = binary ? null : ptyControl(data);
			if (resize) pty.resize(resize.cols, resize.rows).catch(() => {});
			else pty.write(data);
		});
		connection.on("close", () => pty.close().catch(() => {}));
		pty.exited.then((code) => {
			if (connection.readyState !== WebSocket.OPEN) return;
			connection.send(JSON.stringify({ type: "exit", code }));
			connection.close(1000);
		});
	};

	const proxyUpgrade = async (request, socket, head, route) => {
		const upstream = await workspaces.connectPort(route.id, route.port);
		const headers = proxyRequestHeaders(request.headers, `localhost:${route.port}`);
		upstream.write(rawRequestHead("GET", route.path, { ...headers, connection: "Upgrade", upgrade: request.headers.upgrade ?? "websocket" }));
		if (head.length) upstream.write(head);
		upstream.on("error", () => socket.destroy());
		socket.on("error", () => upstream.destroy());
		upstream.on("close", () => socket.destroy());
		socket.on("close", () => upstream.destroy());
		socket.pipe(upstream);
		upstream.pipe(socket);
	};

	const handleUpgrade = async (request, socket, head) => {
		socket.on("error", () => socket.destroy());
		try {
			const problem = request.method === "GET" ? streamProblem(request) : "upgrades must be GET";
			if (problem) return rejectUpgrade(socket, 403, `forbidden: ${problem}`);
			const route = parseInteractiveRoute(request.url ?? "");
			if (!route) return rejectUpgrade(socket, 404, "not found");
			if (route.kind === "pty") return await openPtySocket(request, socket, head, route);
			return await proxyUpgrade(request, socket, head, route);
		} catch (error) {
			if (error instanceof WorkspaceError) return rejectUpgrade(socket, error.status, error.message);
			logFailure("Workspace host upgrade failed", error);
			return rejectUpgrade(socket, 502, "the workspace could not be reached");
		}
	};

	const handle = async (request, response) => {
		const reply = (status, value) => {
			if (response.headersSent) return void response.destroy();
			response.writeHead(status, { "content-type": "application/json" });
			response.end(JSON.stringify(value));
		};
		try {
			const target = request.url ?? "";
			if (INTERACTIVE.test(target)) {
				const problem = streamProblem(request);
				if (problem) return reply(403, { error: `forbidden: ${problem}` });
				const route = parseInteractiveRoute(target);
				if (route?.kind === "http") return await proxyHttp(request, response, route);
				if (route?.kind === "pty") return reply(426, { error: "the PTY is a WebSocket: send an upgrade" });
			}
			const body = await readBody(request);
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
			if (INTERACTIVE.test(request.url ?? "")) return reply(502, { error: "the workspace port could not be reached" });
			logFailure("Workspace host request failed", error);
			return reply(500, { error: "internal error" });
		}
	};
	const server = tls ? createHttpsServer(tls, handle) : createHttpServer(handle);
	server.on("upgrade", handleUpgrade);
	return server;
}

export const HEARTBEAT_EVERY_MS = 15_000;

/**
 * Tells the edge every 15 s that this host is alive and how full it is
 * (POST /host/v1/heartbeat with the slot grant enrollment gave), and keeps a
 * renewed grant. A 401 or 403 means the host lost its slot: onRejected.
 */
export function startHeartbeats({ url, grant, workspaces, fetcher = fetch, intervalMs = HEARTBEAT_EVERY_MS, onRejected, onFleet, log = console, start = true }) {
	let current = grant;
	const beat = async () => {
		try {
			const { capacity, freeSlots, draining } = await workspaces.health();
			const response = await fetcher(url, {
				method: "POST",
				headers: { authorization: `Bearer ${current}`, "content-type": "application/json" },
				// `draining` only when true (a spot host about to be reclaimed): the edge keeps its fields and ignores the rest.
				body: JSON.stringify({ capacity, freeSlots, ...(draining ? { draining: true } : {}), version: VERSION }),
				signal: AbortSignal.timeout(10_000),
			});
			if (response.status === 401 || response.status === 403) return onRejected(response.status);
			if (!response.ok) throw new Error(`edge answered ${response.status}`);
			const answer = await response.json();
			if (typeof answer?.grant === "string") current = answer.grant;
			// The fleet's totals (hosts, capacity, free slots): the scaler's input; it never throws.
			if (answer?.fleet && onFleet) await onFleet(answer.fleet);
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
 * Calls `onNotice` once when EC2 posts a spot interruption notice (two minutes before the instance is taken), and, when
 * `onRebalance` is given, once when EC2 recommends a rebalance (an earlier, softer warning that the instance is at
 * elevated risk). Does nothing (resolves false) when IMDS does not answer, so it is safe off EC2. A rebalance does not
 * stop the poll: the notice may still follow.
 */
export async function watchSpotInterruption({ onNotice, onRebalance, fetcher = fetch, intervalMs = 5_000, log = console }) {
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
	const ask = async (path) => {
		let response = await fetcher(`${IMDS}${path}`, {
			headers: { "x-aws-ec2-metadata-token": current },
			signal: AbortSignal.timeout(2_000),
		});
		if (response.status === 401) {
			current = await token();
			response = await fetcher(`${IMDS}${path}`, {
				headers: { "x-aws-ec2-metadata-token": current },
				signal: AbortSignal.timeout(2_000),
			});
		}
		return response;
	};
	let rebalanced = false;
	const timer = setInterval(async () => {
		try {
			const response = await ask("/meta-data/spot/instance-action");
			if (response.status === 200) {
				clearInterval(timer);
				onNotice(await response.text());
				return;
			}
			if (onRebalance && !rebalanced) {
				const recommendation = await ask("/meta-data/events/recommendations/rebalance");
				if (recommendation.status === 200) {
					rebalanced = true;
					onRebalance(await recommendation.text());
				}
			}
		} catch (error) {
			log.warn(JSON.stringify({ level: "warn", message: "Spot notice poll failed", error: String(error) }));
		}
	}, intervalMs);
	timer.unref?.();
	return true;
}

/** EC2 leaves two minutes after a spot notice; the unit gives the agent 110 s to stop (TimeoutStopSec). */
const DEFAULT_SAVE_DEADLINE_MS = 100_000;
/** Time kept back from the notice for the exit and the last heartbeat; never less than this much to save. */
const NOTICE_GRACE_MS = 15_000;
const MIN_SAVE_DEADLINE_MS = 20_000;

/**
 * How long the final checkpoint pass may take, from the notice's own `time` (the instant EC2 will act): what is left
 * minus a grace, between 20 s and 100 s. A notice without a readable time (SIGTERM, malformed text) gets 100 s.
 */
export function noticeDeadlineMs(notice, nowMs = Date.now()) {
	try {
		const time = Date.parse(JSON.parse(notice ?? "")?.time);
		if (!Number.isFinite(time)) return DEFAULT_SAVE_DEADLINE_MS;
		return Math.min(DEFAULT_SAVE_DEADLINE_MS, Math.max(MIN_SAVE_DEADLINE_MS, time - nowMs - NOTICE_GRACE_MS));
	} catch {
		return DEFAULT_SAVE_DEADLINE_MS;
	}
}

/** Signals of an ordinary stop or restart of the unit (a system update, an operator): the instance itself stays. */
const RESTART_SIGNALS = new Set(["SIGTERM", "SIGINT"]);

/**
 * A tmpfs marker left when EC2 takes the instance: the unit restarts the agent, which must then stay drained. Never left
 * by an ordinary restart: that agent would refuse all work for the rest of the instance's life (2026-12-24).
 */
export const DRAIN_MARKER = "/run/ytimesy-host-draining";

/** True (and the host drains) when a previous run left the marker; off EC2 and on a fresh instance it is absent. */
export function resumeDrainIfMarked({ workspaces, exists = existsSync }) {
	if (!exists(DRAIN_MARKER)) return false;
	workspaces.setDraining("restarted after a termination notice");
	return true;
}

/**
 * What a host does when it is about to be taken away.
 * `rebalance` (EC2's early recommendation): stop admitting, tell the edge at once (placement sends new work elsewhere,
 * the fleet asks for a replacement), push every workspace's work in progress, and keep serving: the instance may never
 * be interrupted.
 * `terminate` (the two-minute notice, or SIGTERM): the same, then stop taking requests, push once more within the
 * notice's deadline, and exit. A failure of the heartbeat or of any push never prevents the exit.
 */
export function createDrain({ server, workspaces, beat, persist, exit = process.exit, log = console, now = Date.now }) {
	let early = false;
	let final = false;
	const say = (entry) => log.log(JSON.stringify({ level: "info", ...entry }));
	const tell = async () => {
		try {
			await beat?.();
		} catch (error) {
			log.warn?.(JSON.stringify({ level: "warn", message: "Draining heartbeat failed", error: String(error) }));
		}
	};
	return {
		async rebalance(notice) {
			if (early || final) return;
			early = true;
			say({ message: "Workspace host draining early", reason: "rebalance recommendation", notice });
			workspaces.setDraining?.("rebalance");
			await tell();
			try {
				say({ message: "Early checkpoints", results: await workspaces.checkpointAll({ deadlineMs: DEFAULT_SAVE_DEADLINE_MS }) });
			} catch (error) {
				log.warn?.(JSON.stringify({ level: "warn", message: "Early checkpoint pass failed", error: String(error) }));
			}
		},
		async terminate(reason, notice) {
			if (final) return;
			final = true;
			const deadlineMs = noticeDeadlineMs(notice, now());
			say({ message: "Workspace host shutting down", reason, deadlineMs });
			const restarting = RESTART_SIGNALS.has(reason);
			workspaces.setDraining?.(restarting ? "restart" : "terminate");
			try {
				if (!restarting) persist?.(reason);
			} catch (error) {
				log.warn?.(JSON.stringify({ level: "warn", message: "Could not leave the draining marker", error: String(error) }));
			}
			await tell();
			server.close();
			try {
				say({ message: "Shutdown checkpoints", results: await workspaces.checkpointAll({ deadlineMs }) });
			} catch (error) {
				log.warn?.(JSON.stringify({ level: "warn", message: "Shutdown checkpoint pass failed", error: String(error) }));
			}
			exit(0);
		},
	};
}

/** Stops taking requests, checkpoints the workspaces that have a remote, then exits (once, whoever asks first). */
export function shutdownOnce({ server, workspaces, exit = process.exit, log = console, beat, now }) {
	const drain = createDrain({ server, workspaces, beat, exit, log, now });
	return (reason, notice) => drain.terminate(reason, notice);
}

/**
 * The fleet scaler (scaler.mjs) on a host that runs in the fleet's Auto Scaling group (WORKSPACE_HOST_SCALING=off turns it off): it asks for
 * hosts when the fleet runs low and retires this one when it is empty. Off, or when IMDS does not answer, nothing happens.
 */
async function fleetScaler(workspaces) {
	// The fleet's group is a constant of the fleet (infra/alchemy/src/workspace-host-fleet.ts); off EC2 IMDS does not answer.
	const group = process.env.WORKSPACE_HOST_ASG ?? "ytimesy-workspace-host";
	if (process.env.WORKSPACE_HOST_SCALING === "off") return undefined;
	try {
		const token = await (await fetch(`${IMDS}/api/token`, { method: "PUT", headers: { "x-aws-ec2-metadata-token-ttl-seconds": "300" }, signal: AbortSignal.timeout(2_000) })).text();
		const instanceId = (await (await fetch(`${IMDS}/meta-data/instance-id`, { headers: { "x-aws-ec2-metadata-token": token }, signal: AbortSignal.timeout(2_000) })).text()).trim();
		const aws = autoscalingClient({ group, region: process.env.WORKSPACE_HOST_REGION ?? "us-east-1", credentials: instanceRoleCredentials() });
		return createScaler({ workspaces, aws, instanceId }).onFleet;
	} catch (error) {
		console.warn(JSON.stringify({ level: "warn", message: "Fleet scaling is off (IMDS unavailable)", error: String(error?.message ?? error) }));
		return undefined;
	}
}

/**
 * The Backend this host runs workspaces on (WORKSPACE_HOST_RUNTIME, backend.mjs): Docker containers by default,
 * Firecracker microVMs when asked. Throws, naming what is missing, when the host cannot run the one it was given.
 */
export async function createHostBackend({ env = process.env, directory, docker = dockerCli, firecracker = createFirecrackerBackendFromEnv } = {}) {
	if (backendKind(env) === "firecracker") {
		const backend = firecracker(env);
		await backend.preflight();
		return backend;
	}
	const runtime = await detectRuntime(docker);
	await ensureBaseImage(docker, { directory, baseImage: env.WORKSPACE_HOST_IMAGE || "ubuntu:24.04" });
	return createDockerBackend({ runtime, diskQuota: env.WORKSPACE_HOST_DISK_QUOTA === "1" });
}

async function main() {
	const publicKey = process.env.WORKSPACE_HOST_PUBLIC_KEY ?? "";
	if (!publicKey) throw new Error("WORKSPACE_HOST_PUBLIC_KEY is required.");
	const directory = dirname(fileURLToPath(import.meta.url));
	// One runtime per host (backend.mjs).
	const backend = await createHostBackend({ directory });
	const runtime = backend.runtime;
	// Admission follows the host's real memory and disk (density.mjs); a fixed number only caps memory-resident workspaces.
	const capacity = process.env.WORKSPACE_HOST_CAPACITY ? Number(process.env.WORKSPACE_HOST_CAPACITY) : undefined;
	// Mirrors of repositories (repo-cache.mjs) live beside the host's state, outside every workspace; WORKSPACE_HOST_REPO_CACHE=off disables them.
	const repoCache =
		process.env.WORKSPACE_HOST_REPO_CACHE === "off"
			? null
			: createRepoCache({
					directory: process.env.WORKSPACE_HOST_REPO_CACHE_DIR || "/var/lib/workspace-host/repo-cache",
					maxBytes: process.env.WORKSPACE_HOST_REPO_CACHE_GIB ? Number(process.env.WORKSPACE_HOST_REPO_CACHE_GIB) * 1024 ** 3 : undefined,
				});
	const workspaces = createWorkspaces({ backend, capacity, repoCache });
	// Firecracker hosts log their memory (fc-memory, firecracker-telemetry.mjs) so a load test can tune the per-VM reserve.
	startMemoryTelemetry({ backend, workspaces });
	// Idle workspaces are stopped (disk kept) so a host carries far more workspaces than it can run at once.
	setInterval(() => {
		workspaces.reapIdle().catch((error) => console.error(JSON.stringify({ level: "error", message: "Idle reaper failed", error: String(error?.message ?? error) })));
	}, Number(process.env.WORKSPACE_HOST_REAP_MS ?? 30_000)).unref();
	const certificate = process.env.WORKSPACE_HOST_TLS_CERT;
	const tls = certificate ? { cert: readFileSync(certificate), key: readFileSync(process.env.WORKSPACE_HOST_TLS_KEY ?? "") } : undefined;
	const server = createWorkspaceHostServer({ publicKey, workspaces, tls });
	const port = Number(process.env.PORT ?? 8443);
	// Without TLS, tokens in request bodies would cross the network in clear: stay on loopback.
	const host = process.env.WORKSPACE_HOST_LISTEN ?? (tls ? "0.0.0.0" : "127.0.0.1");
	server.listen(port, host, () =>
		console.log(JSON.stringify({ level: "info", message: "Workspace host listening", host, port, tls: Boolean(tls), runtime, capacity })),
	);
	// A heartbeat a drain can trigger at once (set below, once enrolled): the edge learns "draining" without waiting 15 s.
	let heartbeats;
	const drain = createDrain({
		server,
		workspaces,
		beat: () => heartbeats?.beat(),
		persist: (reason) => writeFileSync(DRAIN_MARKER, `${reason}\n`),
	});
	// An agent restarted by the unit after it drained for a notice stays drained until the instance is taken.
	resumeDrainIfMarked({ workspaces });
	process.once("SIGTERM", () => drain.terminate("SIGTERM"));
	process.once("SIGINT", () => drain.terminate("SIGINT"));
	// Enrolled hosts (enroll.mjs wrote these): a host that lost its slot exits,
	// and systemd's restart enrolls it again (workspaces keep running in Docker).
	if (process.env.WORKSPACE_HOST_HEARTBEAT_URL && process.env.WORKSPACE_HOST_GRANT)
		heartbeats = startHeartbeats({
			url: process.env.WORKSPACE_HOST_HEARTBEAT_URL,
			grant: process.env.WORKSPACE_HOST_GRANT,
			workspaces,
			onFleet: await fleetScaler(workspaces),
			onRejected: (status) => {
				console.error(JSON.stringify({ level: "error", message: "The edge refused this host's heartbeat; enrolling again", status }));
				process.exit(1);
			},
		});
	// EC2's rebalance recommendation drains early; the two-minute notice drains, saves within what is left of it, and exits.
	await watchSpotInterruption({
		onNotice: (notice) => drain.terminate("spot interruption", notice),
		onRebalance: (notice) => drain.rebalance(notice),
	});
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(JSON.stringify({ level: "error", message: "Workspace host failed to start", error: String(error?.stack ?? error) }));
		process.exit(1);
	});
}

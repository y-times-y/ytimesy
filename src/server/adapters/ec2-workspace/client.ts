import { ec2PreviewHostname, ec2PreviewRuleId } from "#/domain/ec2-preview";
import { WorkspaceId } from "#/domain/ids";
import { MachineOperationUnavailable } from "#/domain/machine-provider";
import { type MachineSizeId, machineSize } from "#/domain/machine-size";
import type {
	CommandOutput,
	WorkspaceMachines,
} from "#/server/services/workspace-machines";
import type { RemoteSocket } from "#/server/sockets/client-socket";
import { runnerRequestHeaders } from "../claude-runner-box";
import {
	type HostSocketRequest,
	type OpenHostSocket,
	openHostSocket,
} from "./host-socket";

/**
 * WorkspaceMachines over the EC2 workspace hosts ("workspace host v1": one
 * docker container per workspace, the host's HTTP API signed by the edge like
 * the Claude runner box, see runnerRequestHeaders). A workspace lives on the
 * host that made it; its id is the plain machine slug (provider_ref is never
 * prefixed), so each client finds and remembers which host holds an id.
 */
export type Ec2WorkspaceHostConfig = {
	/** Base URLs (YTIMESY_EC2_WORKSPACE_HOSTS). */
	readonly hosts: readonly string[];
	/** The current base URLs (the enrolled hosts in workspace_host), asked instead of `hosts` when given. */
	readonly listHosts?: () => Promise<readonly string[]>;
	/** Ed25519 private key, base64 PKCS8 DER (YTIMESY_WORKSPACE_HOST_SIGNING_KEY). */
	readonly signingKey: string;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
	/** Where the edge serves EC2 previews (YTIMESY_EC2_PREVIEW_DOMAIN); without it previews are refused. */
	readonly previewDomain?: string;
	readonly openSocket?: OpenHostSocket;
	/** New workspaces go to a host running this runtime while one has a free slot, else to any host (YTIMESY_EC2_PREFER_FIRECRACKER). */
	readonly preferRuntime?: "firecracker";
};

/** A workspace terminal as the terminal socket drives it (the subset of Freestyle's PtySession it uses). */
export type WorkspacePty = {
	write(data: Uint8Array | string): void;
	resize(size: { cols: number; rows: number }): void;
	detach(): void;
};

export type WorkspacePtyEvents = {
	readonly onData: (data: Uint8Array) => void;
	/** The socket failed, or the terminal ended without the edge detaching it. */
	readonly onError: (cause: unknown) => void;
};

/** The cookie the edge's preview sign-in sets (vm-edge-auth.ts PREVIEW_COOKIE); never forwarded to the app. */
const PREVIEW_COOKIE = "__Host-ytimesy-preview";
/** Headers the edge adds or Cloudflare sets, none of which is the app's business. */
const UNFORWARDED_REQUEST_HEADERS =
	/^(host|cookie|connection|keep-alive|upgrade|cf-.*|x-ytimesy-.*|x-forwarded-.*|x-real-ip)$/i;

function cookiesWithout(header: string | null, name: string) {
	const kept = (header ?? "")
		.split(";")
		.map((part) => part.trim())
		.filter((part) => part && part.split("=")[0] !== name);
	return kept.length ? kept.join("; ") : null;
}

/** What a workspace app sees of a browser's preview request: its own headers, the browser's host, no preview cookie. */
export function previewForwardHeaders(request: Request) {
	const headers = new Headers();
	for (const [name, value] of request.headers)
		if (!UNFORWARDED_REQUEST_HEADERS.test(name)) headers.set(name, value);
	const cookie = cookiesWithout(request.headers.get("cookie"), PREVIEW_COOKIE);
	if (cookie) headers.set("cookie", cookie);
	if (request.headers.get("upgrade")) {
		headers.set("upgrade", request.headers.get("upgrade") ?? "websocket");
		headers.set("connection", "Upgrade");
	}
	headers.set("x-ytimesy-forwarded-host", new URL(request.url).host);
	return headers;
}

export type Ec2WorkspaceHealth = {
	readonly ok: true;
	readonly version: string;
	readonly workspaces: number;
	readonly capacity: number;
	readonly freeSlots: number;
	readonly runtime: "runsc" | "runc" | "firecracker";
	/** Template images this host holds (a chat can start from one: workspace-host v1.2). */
	readonly templates?: readonly string[];
	/**
	 * Set by a spot host that is about to be reclaimed (EC2's rebalance recommendation or its two-minute notice): it admits
	 * nothing new, so placement never picks it and the fleet reading does not count it.
	 */
	readonly draining?: boolean;
};

export type Ec2WorkspaceCheckout = {
	readonly url: string;
	readonly ref: string;
	/** Used for this clone only; the host never writes it to disk. */
	readonly token?: string;
	readonly wipRef?: string;
};

export type Ec2WorkspaceCreate = {
	readonly id: string;
	readonly cpu: number;
	readonly memoryMiB: number;
	readonly diskMiB: number;
	readonly image?: string;
	/** Start from this template (a host that holds it is preferred); without one, from the base image. */
	readonly template?: string;
	readonly checkout?: Ec2WorkspaceCheckout;
};

export type Ec2WorkspaceCheckpoint = {
	readonly remote: string;
	readonly ref: string;
	readonly token?: string;
	readonly message?: string;
};

/** A host refused or failed a request, or no host could be reached. */
export class Ec2WorkspaceHostError extends Error {
	readonly _tag = "Ec2WorkspaceHostError";
	constructor(
		readonly operation: string,
		/** The host's HTTP status; null when the request never got an answer. */
		readonly status: number | null,
		message: string,
	) {
		super(message);
		this.name = "Ec2WorkspaceHostError";
	}
}

const WORKSPACE_ID = /^[a-z0-9-]{8,64}$/;
const SIGNED_FOR_MS = 5 * 60_000;
const HEALTH_FOR_MS = 10_000;
const MAX_EXEC_MS = 900_000;
/** A bare 502/503 inside this long is the tunnel failing to reach the host agent, and is retried once. */
const TUNNEL_RETRY_WITHIN_MS = 3_000;
const TUNNEL_RETRY_AFTER_MS = 400;
const DEFAULT_CALL_MS = 60_000;
/** Cloning a repository or copying a filesystem takes longer than a call. */
const BUILD_CALL_MS = 10 * 60_000;
const TIMED_OUT_EXIT = 124;
const SETTING = "YTIMESY_WORKSPACE_HOST_SIGNING_KEY";

function workspaceIdOf(id: string) {
	if (!WORKSPACE_ID.test(id))
		throw new Ec2WorkspaceHostError(
			"create",
			null,
			`An EC2 workspace id must match ${WORKSPACE_ID}: ${id}`,
		);
	return id;
}

function bytesToBase64(bytes: Uint8Array) {
	let binary = "";
	for (let at = 0; at < bytes.length; at += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
	return btoa(binary);
}

function base64ToBytes(base64: string) {
	return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/** The resources a machine size gives a container. */
export function ec2WorkspaceResources(size?: MachineSizeId) {
	const { cpu, memory, storage } = machineSize(size);
	return { cpu, memoryMiB: memory, diskMiB: storage };
}

/** The host with the most free slots, or null when none has one. */
export function roomiestHost(
	health: readonly {
		readonly host: string;
		readonly health: Ec2WorkspaceHealth | null;
	}[],
	/** Only a host that holds this template counts. */
	template?: string,
	/** A host running this runtime wins while one has a free slot (a workspace never changes runtime, so this only steers new ones). */
	preferRuntime?: Ec2WorkspaceHealth["runtime"],
) {
	const eligible = health.filter(
		({ health: seen }) =>
			seen?.ok &&
			!seen.draining &&
			seen.freeSlots > 0 &&
			(template === undefined || seen.templates?.includes(template)),
	);
	const preferred = preferRuntime
		? eligible.filter(({ health: seen }) => seen?.runtime === preferRuntime)
		: [];
	let best: { host: string; freeSlots: number } | null = null;
	for (const { host, health: seen } of preferred.length ? preferred : eligible)
		if (seen && seen.freeSlots > (best?.freeSlots ?? 0))
			best = { host, freeSlots: seen.freeSlots };
	return best?.host ?? null;
}

/** WorkspaceMachines plus what only an EC2 host does (a create with a checkout, checkpoints, health, its terminal and ports). */
export type Ec2WorkspaceMachines = WorkspaceMachines &
	Required<
		Pick<
			WorkspaceMachines,
			| "pause"
			| "readFile"
			| "forkWorkspace"
			| "publishHttpRoute"
			| "listHttpRoutes"
			| "withdrawHttpRoutes"
		>
	> & {
		/** A terminal in the workspace over the host's signed PTY WebSocket. */
		readonly openPty: (
			id: WorkspaceId,
			size: { cols: number; rows: number; cwd?: string; command?: string },
			events: WorkspacePtyEvents,
		) => Promise<WorkspacePty>;
		/** A browser's request to one of the workspace's ports, sent through its host; the answer streams back as is. */
		readonly forwardHttp: (
			id: WorkspaceId,
			port: number,
			request: Request,
		) => Promise<Response>;
		/** A WebSocket to one of the workspace's ports (the desktop viewer). */
		readonly openPortSocket: (
			id: WorkspaceId,
			port: number,
			path: string,
			request: HostSocketRequest,
		) => Promise<RemoteSocket>;
		readonly createWorkspace: (
			request: Ec2WorkspaceCreate,
		) => Promise<WorkspaceId>;
		/** A command with environment values the host hands the process on stdin (never in argv). */
		readonly execWithEnv: (
			id: WorkspaceId,
			command: string,
			timeoutMs: number | undefined,
			env: Record<string, string>,
		) => Promise<CommandOutput>;
		readonly describe: (id: string) => Promise<{
			id: string;
			state: "running" | "paused" | "missing";
			cpu: number;
			memoryMiB: number;
		}>;
		readonly checkpoint: (
			id: WorkspaceId,
			request: Ec2WorkspaceCheckpoint,
		) => Promise<{ commit: string | null; pushed: boolean }>;
		readonly health: () => Promise<
			{ host: string; health: Ec2WorkspaceHealth | null }[]
		>;
		/** Keeps the workspace as a template image on its own host (replacing one of that name). */
		readonly snapshotTemplate: (
			id: WorkspaceId,
			name: string,
		) => Promise<{ name: string; host: string }>;
		/** Removes a template from every host that has it; the hosts it was removed from. */
		readonly removeTemplate: (name: string) => Promise<{ removedOn: string[] }>;
	};

/** What a command that ran out of time on an EC2 host tells its reader. */
function timedOutNote(limitMs: number, requestedMs: number | undefined) {
	const seconds = Math.round(limitMs / 1000);
	const capped = (requestedMs ?? 0) >= MAX_EXEC_MS;
	return capped
		? `[The command was stopped after ${seconds} s: an EC2 workspace ends any one command at ${MAX_EXEC_MS / 1000} s and cannot resume it. Split it into shorter commands, or start it in the background (nohup ... &) and poll its log.]`
		: `[The command was stopped after ${seconds} s, its time limit. Run it again with a longer limit, or start it in the background and poll its log.]`;
}

export function createEc2WorkspaceMachines(
	config: Ec2WorkspaceHostConfig,
): Ec2WorkspaceMachines {
	const fetcher = config.fetch ?? fetch;
	const now = config.now ?? Date.now;
	const openSocket = config.openSocket ?? openHostSocket;
	const hostOf = new Map<string, string>();
	const currentHosts = config.listHosts ?? (async () => config.hosts);
	let health:
		| {
				at: number;
				hosts: Promise<{ host: string; health: Ec2WorkspaceHealth | null }[]>;
		  }
		| undefined;

	async function call<T>(
		host: string,
		operation: string,
		method: "GET" | "POST" | "DELETE",
		path: string,
		input: Record<string, unknown> | undefined,
		timeoutMs = DEFAULT_CALL_MS,
	): Promise<{ status: number; value: T }> {
		const url = new URL(
			path.replace(/^\//, ""),
			host.endsWith("/") ? host : `${host}/`,
		);
		const target = `${url.pathname}${url.search}`;
		// A bodiless POST still sends a JSON object; GET and DELETE send nothing.
		const body = method === "POST" ? JSON.stringify(input ?? {}) : "";
		const headers = await runnerRequestHeaders(
			{ signingKey: config.signingKey },
			target,
			body,
			now(),
			{ method, ttlMs: SIGNED_FOR_MS, setting: SETTING },
		);
		// A bare 502/503 that comes back quickly is the tunnel saying it could not reach the host agent (the host's own
		// refusals carry a JSON error): the request never ran, so one more try is safe. A slow one might have run a command
		// before the connection broke, so it is not repeated.
		const startedAt = now();
		let attempt = 0;
		let response: Response;
		let value: (T & { error?: unknown }) | null;
		for (;;) {
			try {
				response = await fetcher(url, {
					method,
					redirect: "manual",
					signal: AbortSignal.timeout(timeoutMs),
					headers: {
						...headers,
						...(method === "POST"
							? { "content-type": "application/json" }
							: {}),
					},
					...(method === "POST" ? { body } : {}),
				});
			} catch (error) {
				const timedOut =
					error instanceof Error &&
					(error.name === "TimeoutError" || error.name === "AbortError");
				throw new Ec2WorkspaceHostError(
					operation,
					null,
					timedOut
						? `The EC2 workspace host did not answer ${operation} in time.`
						: `The EC2 workspace host could not be reached for ${operation}.`,
				);
			}
			value = (await response.json().catch(() => null)) as
				| (T & { error?: unknown })
				| null;
			const tunnelRefused =
				(response.status === 502 || response.status === 503) &&
				!(typeof value?.error === "string" && value.error);
			if (
				tunnelRefused &&
				attempt === 0 &&
				now() - startedAt < TUNNEL_RETRY_WITHIN_MS
			) {
				attempt += 1;
				await new Promise((resolve) =>
					setTimeout(resolve, TUNNEL_RETRY_AFTER_MS),
				);
				continue;
			}
			break;
		}
		if (!response.ok) {
			const reason =
				typeof value?.error === "string" && value.error
					? value.error
					: `HTTP ${response.status}`;
			throw new Ec2WorkspaceHostError(
				operation,
				response.status,
				response.status === 404
					? `EC2 workspace not found (${operation}): ${reason}`
					: `The EC2 workspace host refused ${operation}: ${reason}`,
			);
		}
		if (value === null || typeof value !== "object")
			throw new Ec2WorkspaceHostError(
				operation,
				response.status,
				`The EC2 workspace host answered ${operation} with no JSON.`,
			);
		return { status: response.status, value };
	}

	function hostHealth() {
		if (!health || now() - health.at >= HEALTH_FOR_MS)
			health = {
				at: now(),
				hosts: currentHosts().then((hosts) =>
					Promise.all(
						hosts.map(async (host) => ({
							host,
							health: await call<Ec2WorkspaceHealth>(
								host,
								"health",
								"GET",
								"/health",
								undefined,
								10_000,
							)
								.then(({ value }) => (value.ok === true ? value : null))
								.catch(() => null),
						})),
					),
				),
			};
		return health.hosts;
	}

	async function hostForNewWorkspace(template?: string) {
		const seen = await hostHealth();
		// A host holding the template starts from it; with none (not built yet, or its holders full) any host builds from the base image.
		const holder = template
			? roomiestHost(seen, template, config.preferRuntime)
			: null;
		if (holder) return { host: holder, fromTemplate: true };
		const host = roomiestHost(seen, undefined, config.preferRuntime);
		if (!host)
			throw new Ec2WorkspaceHostError(
				"create",
				503,
				"No EC2 workspace host has a free slot.",
			);
		return { host, fromTemplate: false };
	}

	/** The host holding this id, asking every host when it is not known yet; null when none has it. */
	async function locate(id: string) {
		const known = hostOf.get(id);
		if (known) return known;
		const found = await Promise.all(
			(await currentHosts()).map((host) =>
				call<{ state?: string }>(
					host,
					"find",
					"GET",
					`/v1/workspaces/${encodeURIComponent(id)}`,
					undefined,
					10_000,
				)
					.then(({ value }) =>
						value.state && value.state !== "missing" ? host : null,
					)
					.catch(() => null),
			),
		);
		const host = found.find((value) => value !== null) ?? null;
		if (host) hostOf.set(id, host);
		return host;
	}

	async function onHost<T>(
		id: string,
		operation: string,
		method: "GET" | "POST" | "DELETE",
		suffix: string,
		input?: Record<string, unknown>,
		timeoutMs?: number,
	) {
		const host = await locate(id);
		if (!host)
			throw new Ec2WorkspaceHostError(
				operation,
				404,
				`EC2 workspace not found (${operation}): ${id}`,
			);
		try {
			return (
				await call<T>(
					host,
					operation,
					method,
					`/v1/workspaces/${encodeURIComponent(id)}${suffix}`,
					input,
					timeoutMs,
				)
			).value;
		} catch (error) {
			// Deleted or moved: the next call asks every host again.
			if (error instanceof Ec2WorkspaceHostError && error.status === 404)
				hostOf.delete(id);
			throw error;
		}
	}

	async function createWorkspace(request: Ec2WorkspaceCreate) {
		const id = workspaceIdOf(request.id);
		const { template, ...rest } = request;
		// Idempotent on the host: a retry of a create lands where the first did.
		const known = await locate(id);
		const placed = known
			? { host: known, fromTemplate: false }
			: await hostForNewWorkspace(template);
		await call(
			placed.host,
			"create",
			"POST",
			"/v1/workspaces",
			{
				...rest,
				id,
				...(placed.fromTemplate && template
					? { image: `ytimesy-template:${template}` }
					: {}),
			},
			BUILD_CALL_MS,
		);
		const host = placed.host;
		hostOf.set(id, host);
		health = undefined;
		return WorkspaceId(id);
	}

	const readFile = async (workspaceId: WorkspaceId, path: string) => {
		const { base64 } = await onHost<{ base64: string | null }>(
			workspaceId,
			"read",
			"POST",
			"/read",
			{ path },
		);
		return base64 === null ? null : base64ToBytes(base64);
	};

	const unavailable =
		(operation: string) =>
		(..._args: unknown[]): Promise<never> =>
			Promise.reject(new MachineOperationUnavailable("ec2", operation));

	/** The URL and signature for a streamed request (PTY, proxy): the body is not covered, as the host expects. */
	async function signedStream(
		operation: string,
		id: string,
		method: string,
		suffix: string,
	) {
		const host = await locate(id);
		if (!host)
			throw new Ec2WorkspaceHostError(
				operation,
				404,
				`EC2 workspace not found (${operation}): ${id}`,
			);
		const url = new URL(
			`v1/workspaces/${encodeURIComponent(id)}${suffix}`,
			host.endsWith("/") ? host : `${host}/`,
		);
		const headers = await runnerRequestHeaders(
			{ signingKey: config.signingKey },
			`${url.pathname}${url.search}`,
			"",
			now(),
			{ method, ttlMs: SIGNED_FOR_MS, setting: SETTING },
		);
		return { url, headers };
	}

	const socketUrl = (url: URL) => url.href.replace(/^http/i, "ws");

	const openPty: Ec2WorkspaceMachines["openPty"] = async (id, size, events) => {
		const query = new URLSearchParams({
			cols: String(size.cols),
			rows: String(size.rows),
			...(size.cwd ? { cwd: size.cwd } : {}),
			...(size.command ? { command: size.command } : {}),
		});
		const { url, headers } = await signedStream(
			"terminal",
			id,
			"GET",
			`/pty?${query}`,
		);
		const socket = await openSocket(socketUrl(url), { headers });
		let detached = false;
		socket.onMessage((data, binary) => {
			if (binary && typeof data !== "string") events.onData(data);
		});
		socket.onClose(() => {
			if (!detached) events.onError(new Error("The terminal session ended."));
		});
		const encoder = new TextEncoder();
		return {
			// Text frames are the host's control messages: keystrokes always go as bytes.
			write: (data) => {
				if (socket.open)
					socket.send(typeof data === "string" ? encoder.encode(data) : data);
			},
			resize: ({ cols, rows }) => {
				if (socket.open)
					socket.send(JSON.stringify({ type: "resize", cols, rows }));
			},
			detach: () => {
				detached = true;
				socket.close(1000);
			},
		};
	};

	const forwardHttp: Ec2WorkspaceMachines["forwardHttp"] = async (
		id,
		port,
		request,
	) => {
		const incoming = new URL(request.url);
		const { url, headers } = await signedStream(
			"preview",
			id,
			request.method,
			`/http/${port}${incoming.pathname}${incoming.search}`,
		);
		const forwarded = previewForwardHeaders(request);
		for (const [name, value] of Object.entries(headers))
			forwarded.set(name, value);
		const hasBody =
			request.method !== "GET" &&
			request.method !== "HEAD" &&
			request.body !== null;
		return fetcher(url, {
			method: request.method,
			headers: forwarded,
			redirect: "manual",
			...(hasBody ? { body: request.body, duplex: "half" } : {}),
		} as RequestInit);
	};

	const openPortSocket: Ec2WorkspaceMachines["openPortSocket"] = async (
		id,
		port,
		path,
		request,
	) => {
		const { url, headers } = await signedStream(
			"port",
			id,
			"GET",
			`/http/${port}${path.startsWith("/") ? path : `/${path}`}`,
		);
		return openSocket(socketUrl(url), {
			...request,
			headers: { ...request.headers, ...headers },
		});
	};

	/**
	 * An EC2 preview has no route to publish: the edge serves its name itself
	 * and forwards through the host. Public links would need a record of which
	 * ports are shared, which EC2 does not keep yet.
	 */
	const publishHttpRoute: Ec2WorkspaceMachines["publishHttpRoute"] = async (
		_id,
		route,
	) => {
		if (!route.forwardAuthId)
			throw new MachineOperationUnavailable("ec2", "A public preview link");
		const hostname = config.previewDomain
			? ec2PreviewHostname(route.hostname, config.previewDomain)
			: null;
		if (!hostname) throw new MachineOperationUnavailable("ec2", "Preview");
		return {
			origin: `https://${hostname}`,
			ruleId: ec2PreviewRuleId(hostname),
		};
	};

	async function execIn(
		workspaceId: WorkspaceId,
		command: string,
		timeoutMs?: number,
		env?: Record<string, string>,
	): Promise<CommandOutput> {
		const limit = Math.min(timeoutMs ?? DEFAULT_CALL_MS, MAX_EXEC_MS);
		const output = await onHost<{
			stdout: string;
			stderr: string;
			exitCode: number | null;
			timedOut: boolean;
			truncated?: boolean;
		}>(
			workspaceId,
			"exec",
			"POST",
			"/exec",
			{ command, timeoutMs: limit, ...(env ? { env } : {}) },
			limit + 30_000,
		);
		const notes = [
			output.truncated ? "[output truncated at 8 MiB per stream]" : null,
			output.timedOut ? timedOutNote(limit, timeoutMs) : null,
		].filter(Boolean);
		return {
			exitCode: output.exitCode ?? (output.timedOut ? TIMED_OUT_EXIT : 1),
			stdout: output.stdout,
			stderr: notes.length
				? `${output.stderr}\n${notes.join("\n")}`
				: output.stderr,
		};
	}

	return {
		createWorkspace,
		describe: (id) => onHost(id, "describe", "GET", ""),
		checkpoint: (id, request) =>
			onHost(id, "checkpoint", "POST", "/checkpoint", request, BUILD_CALL_MS),
		health: hostHealth,
		snapshotTemplate: async (id, name) => {
			await onHost(
				id,
				"snapshot",
				"POST",
				"/snapshot",
				{ name },
				BUILD_CALL_MS,
			);
			health = undefined;
			const host = await locate(id);
			return { name, host: host ? new URL(host).host : "" };
		},
		removeTemplate: async (name) => {
			const removedOn: string[] = [];
			await Promise.all(
				(await currentHosts()).map(async (host) => {
					try {
						const answer = await call<{ removed?: boolean }>(
							host,
							"removeTemplate",
							"DELETE",
							`/v1/templates/${encodeURIComponent(name)}`,
							undefined,
						);
						if (answer.value.removed) removedOn.push(new URL(host).host);
					} catch {
						// An unreachable host keeps its copy; the next removal asks again.
					}
				}),
			);
			health = undefined;
			return { removedOn: removedOn.sort() };
		},
		exec: (workspaceId, command, timeoutMs) =>
			execIn(workspaceId, command, timeoutMs),
		execWithEnv: (workspaceId, command, timeoutMs, env) =>
			execIn(workspaceId, command, timeoutMs, env),
		writeTextFile: async (workspaceId, path, contents) => {
			await onHost(workspaceId, "write", "POST", "/write", {
				path,
				base64: bytesToBase64(new TextEncoder().encode(contents)),
			});
		},
		readFile,
		readTextFile: async (workspaceId, path) => {
			const bytes = await readFile(workspaceId, path);
			return bytes === null ? null : new TextDecoder().decode(bytes);
		},
		destroy: async (workspaceId) => {
			const host = await locate(workspaceId);
			if (!host) return;
			await call(
				host,
				"destroy",
				"DELETE",
				`/v1/workspaces/${encodeURIComponent(workspaceId)}`,
				undefined,
			);
			hostOf.delete(workspaceId);
			health = undefined;
		},
		ensureRunning: async (workspaceId) => {
			await onHost(workspaceId, "resume", "POST", "/resume");
			return workspaceId;
		},
		isRunning: async (workspaceId) => {
			const host = await locate(workspaceId);
			if (!host) return false;
			const { value } = await call<{ state?: string }>(
				host,
				"describe",
				"GET",
				`/v1/workspaces/${encodeURIComponent(workspaceId)}`,
				undefined,
			);
			return value.state === "running";
		},
		pause: async (workspaceId) => {
			await onHost(workspaceId, "pause", "POST", "/pause");
		},
		/** The snapshot id is a Freestyle template's and means nothing here; the container starts from the host's image. */
		provisionSession: (slug, _snapshotId, size) =>
			createWorkspace({ id: slug, ...ec2WorkspaceResources(size) }),
		forkWorkspace: async (source, slug) => {
			const startedAt = now();
			const newId = workspaceIdOf(slug);
			const host = await locate(source);
			if (!host)
				throw new Ec2WorkspaceHostError(
					"fork",
					404,
					`EC2 workspace not found (fork): ${source}`,
				);
			await call(
				host,
				"fork",
				"POST",
				`/v1/workspaces/${encodeURIComponent(source)}/fork`,
				{ newId },
				BUILD_CALL_MS,
			);
			hostOf.set(newId, host);
			health = undefined;
			return { vm: WorkspaceId(newId), forkMs: now() - startedAt };
		},
		openPty,
		forwardHttp,
		openPortSocket,
		publishHttpRoute,
		listHttpRoutes: async () => [],
		// Nothing published to take down; a preview's cookies are revoked through its grant.
		withdrawHttpRoutes: async () => 0,
		createProofWorkspace: unavailable("A proof workspace"),
		destroySnapshot: unavailable("Snapshots"),
		snapshotEnvironment: unavailable("Environment snapshots"),
		exposeHttp: unavailable("Preview"),
		destroyOrphans: unavailable("Orphan cleanup"),
	};
}

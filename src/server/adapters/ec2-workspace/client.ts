import { WorkspaceId } from "#/domain/ids";
import { MachineOperationUnavailable } from "#/domain/machine-provider";
import { type MachineSizeId, machineSize } from "#/domain/machine-size";
import type {
	CommandOutput,
	WorkspaceMachines,
} from "#/server/services/workspace-machines";
import { runnerRequestHeaders } from "../claude-runner-box";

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
};

export type Ec2WorkspaceHealth = {
	readonly ok: true;
	readonly version: string;
	readonly workspaces: number;
	readonly capacity: number;
	readonly freeSlots: number;
	readonly runtime: "runsc" | "runc";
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
) {
	let best: { host: string; freeSlots: number } | null = null;
	for (const { host, health: seen } of health)
		if (
			seen?.ok &&
			seen.freeSlots > 0 &&
			seen.freeSlots > (best?.freeSlots ?? 0)
		)
			best = { host, freeSlots: seen.freeSlots };
	return best?.host ?? null;
}

/** WorkspaceMachines plus what only an EC2 host does (a create with a checkout, checkpoints, health). */
export type Ec2WorkspaceMachines = WorkspaceMachines &
	Required<Pick<WorkspaceMachines, "pause" | "readFile" | "forkWorkspace">> & {
		readonly createWorkspace: (
			request: Ec2WorkspaceCreate,
		) => Promise<WorkspaceId>;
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
	};

export function createEc2WorkspaceMachines(
	config: Ec2WorkspaceHostConfig,
): Ec2WorkspaceMachines {
	const fetcher = config.fetch ?? fetch;
	const now = config.now ?? Date.now;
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
		let response: Response;
		try {
			response = await fetcher(url, {
				method,
				redirect: "manual",
				signal: AbortSignal.timeout(timeoutMs),
				headers: {
					...headers,
					...(method === "POST" ? { "content-type": "application/json" } : {}),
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
		const value = (await response.json().catch(() => null)) as
			| (T & { error?: unknown })
			| null;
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

	async function hostForNewWorkspace() {
		const host = roomiestHost(await hostHealth());
		if (!host)
			throw new Ec2WorkspaceHostError(
				"create",
				503,
				"No EC2 workspace host has a free slot.",
			);
		return host;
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
		// Idempotent on the host: a retry of a create lands where the first did.
		const host = (await locate(id)) ?? (await hostForNewWorkspace());
		await call(
			host,
			"create",
			"POST",
			"/v1/workspaces",
			{ ...request, id },
			BUILD_CALL_MS,
		);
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

	return {
		createWorkspace,
		describe: (id) => onHost(id, "describe", "GET", ""),
		checkpoint: (id, request) =>
			onHost(id, "checkpoint", "POST", "/checkpoint", request, BUILD_CALL_MS),
		health: hostHealth,
		exec: async (workspaceId, command, timeoutMs): Promise<CommandOutput> => {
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
				{ command, timeoutMs: limit },
				limit + 30_000,
			);
			return {
				exitCode: output.exitCode ?? (output.timedOut ? TIMED_OUT_EXIT : 1),
				stdout: output.stdout,
				stderr: output.truncated
					? `${output.stderr}\n[output truncated at 8 MiB per stream]`
					: output.stderr,
			};
		},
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
		createProofWorkspace: unavailable("A proof workspace"),
		destroySnapshot: unavailable("Snapshots"),
		snapshotEnvironment: unavailable("Environment snapshots"),
		exposeHttp: unavailable("Preview"),
		destroyOrphans: unavailable("Orphan cleanup"),
	};
}

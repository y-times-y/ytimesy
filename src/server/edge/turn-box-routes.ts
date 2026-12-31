import type { ModelMessage } from "ai";
import { z } from "zod";
import { ApiTurnCancelled } from "../../domain/api-turn-failure";
import {
	readBoundedRequestBody,
	readBoundedRequestBytes,
} from "../../domain/bounded-request-body";
import { isClaudeCodeRevision } from "../../domain/claude-code-route";
import { turnFailover } from "../../domain/model-failover";
import type { SessionItem } from "../../domain/session-item";
import {
	deviceRunnerId,
	issueTurnBoxGrant,
	issueTurnBoxIdentity,
	presentedTurnBoxToken,
	TURN_BOX_GRANT_REFRESH_MS,
	TURN_BOX_IDENTITY_REFRESH_MS,
	type TurnBoxGrant,
	type TurnBoxIdentity,
	type TurnBoxReplayGuard,
	verifyDeviceIdentity,
	verifyTurnBoxGrant,
	verifyTurnBoxIdentity,
} from "../../domain/turn-box-grant";
import {
	proxyTurnBoxModel,
	type TurnBoxModelAuthorization,
} from "../../domain/turn-box-model-proxy";
import type {
	DeviceMoveAnswer,
	DeviceMoveRequest,
} from "../../domain/turn-box-protocol";
import {
	type BoxPortOp,
	boxPortArgs,
	checkpointRequest,
	claimRequest,
	deviceMoveRequest,
	deviceRegisterRequest,
	deviceStartRequest,
	finalizeRequest,
	historyRequest,
	portRequest,
	progressRequest,
	registerRequest,
	reserveRequest,
	suggestionRequest,
	TURN_BOX_API_PREFIX,
	TURN_BOX_CLAIM_RECHECK_MS,
	TURN_BOX_CLAUDE_MESSAGE_TAIL,
	TURN_BOX_HANDOFF_HISTORY_BYTES,
	TURN_BOX_MAX_BODY_BYTES,
	TURN_BOX_MAX_HISTORY_BYTES,
	TURN_BOX_MAX_INFLATED_BYTES,
	TURN_BOX_PATHS,
	TurnBoxPortForbidden,
	type TurnBoxTurnIdentity,
} from "../../domain/turn-box-protocol";
import {
	boxTurnUsers,
	localDeviceUsers,
	localFirstEnabledFor,
	localOnlyEnabledFor,
} from "../../domain/turn-executor";
import { MACHINE_CANNOT_START_MESSAGE } from "../../domain/turn-interruption";
import type { ApiTurn } from "../adapters/api-turns";
import { alertMachineCannotStart } from "../adapters/owner-alerts";
import type { DeviceStartOutcome } from "../services/device-send-start";
import { deviceCheckFor } from "./turn-box-runner-check";
import {
	isTurnBoxVmPath,
	releaseTurnBoxVmIdentity,
	routeTurnBoxVm,
	type TurnBoxVmOps,
} from "./turn-box-vm-routes";
import { waitForTurnQueued } from "./turn-queue-signal";

/**
 * The edge half of the thin-client API for turn runner boxes
 * (docs/turn-runner-boxes.md). Off (404) unless YTIMESY_BOX_TURN_USERS names
 * someone. Every turn endpoint is authenticated by a signed per-turn grant
 * and acts only on the turn row the grant names, through the same
 * lease-checked writers the Durable Object uses (api-turns.ts); nothing here
 * writes SQL of its own. The box's secrets are never needed: the edge holds
 * the database, the vault and the signing key.
 */
export interface TurnBoxEdgeOps {
	/** The box is known to the edge and not revoked (turn_runner_box). */
	boxActive(boxId: string): Promise<boolean>;
	/** A user's device (a local chat's computer) is the user's and not revoked (local_device). */
	deviceActive(userId: string, deviceId: string): Promise<boolean>;
	/** The device's heartbeat; false when it was revoked. */
	/** The person's "Ask before using a paid key"; true when it cannot be read. */
	askBeforePaid?(userId: string): Promise<boolean>;
	/** The person's "Switch automatically during outages"; true when it cannot be read. */
	switchesModels?(userId: string): Promise<boolean>;
	registerDevice(
		userId: string,
		deviceId: string,
		input: z.infer<typeof deviceRegisterRequest>,
	): Promise<boolean>;
	/** Claims the oldest queued turn routed to this user's device, or null. */
	claimDevice(userId: string, deviceId: string): Promise<ApiTurn | null>;
	/**
	 * A computer's own send, already started on the computer (local-first
	 * phase 2): stores the message and creates the turn with the computer's
	 * id under its lease, or says why not. Absent: the path answers 404.
	 */
	startDeviceSend?(
		userId: string,
		deviceId: string,
		request: z.infer<typeof deviceStartRequest>,
	): Promise<DeviceStartOutcome>;
	/**
	 * One step of moving a local-only chat (docs/design/local-only-chats.md, 4.6),
	 * from that chat's own computer. Absent: the path answers 404.
	 */
	deviceMove?(
		userId: string,
		deviceId: string,
		request: DeviceMoveRequest,
	): Promise<DeviceMoveAnswer>;
	/** Registers/heartbeats the box; false when it has been revoked. */
	register(
		boxId: string,
		input: { capacity: number; running: number; version?: string },
	): Promise<boolean>;
	/**
	 * Whether a box on a program other than `latest` may restart now: true for
	 * only one such box at a time (the lowest id of those seen lately), so
	 * the others keep claiming while it is away.
	 */
	restartApproved?(boxId: string, latest: string): Promise<boolean>;
	claim(perUserLimit?: number): Promise<ApiTurn | null>;
	releaseClaim(turnId: string, leaseId: string): Promise<void>;
	/**
	 * A claimed turn too long for a box goes back to the queue for its chat's
	 * Durable Object (its admission sweep starts it).
	 */
	handToObject?(turn: ApiTurn): Promise<void>;
	/** Tells the chat's object a turn started on a box (Y² and the user's hub hear it). */
	noteStarted?(turn: ApiTurn): Promise<void>;
	/**
	 * The turn the grant names while it is running under the grant's lease
	 * (id, lease_id, state='running'), and only if it is the grant's user's
	 * chat; null otherwise.
	 */
	loadOwned(grant: TurnBoxGrant): Promise<ApiTurn | null>;
	/**
	 * loadOwned without the messages and items (a socket's renewal and
	 * progress, every write): with `items_from`, the item its row names as the
	 * turn's first, when the row is in the chat-items shape.
	 */
	loadOwnedIdentity?(grant: TurnBoxGrant): Promise<ApiTurn | null>;
	/**
	 * What the box is sent to run the turn: its own items (from `items_from`)
	 * and its model messages, or the last `messageTail` of them (a Claude Code
	 * turn). `notModified` when the row is still at `version`. Null when the
	 * lease moved.
	 */
	history(
		turn: ApiTurn,
		input: { version?: string; messageTail?: number },
	): Promise<
		| { notModified: true; version: string }
		| {
				notModified: false;
				version: string;
				messages: ModelMessage[];
				messagesFrom: number;
				items: SessionItem[];
		  }
		| null
	>;
	renew(turn: ApiTurn): Promise<boolean>;
	/** Whether the renewal just made saw a message sent now waiting for the turn; it reads nothing itself. */
	sentMessageWaiting?(turn: ApiTurn): boolean;
	checkpoint(
		turn: ApiTurn,
		input: z.infer<typeof checkpointRequest>,
	): Promise<void>;
	progress(
		turn: ApiTurn,
		items: z.infer<typeof progressRequest>["items"],
	): Promise<void>;
	finalize(
		turn: ApiTurn,
		input: z.infer<typeof finalizeRequest>,
	): Promise<"completed" | "failed" | "cancelled" | null>;
	cancelRequested(turn: ApiTurn): Promise<boolean>;
	/** A settled turn's suggestion, fenced on the grant's lease. */
	suggestion?(
		grant: TurnBoxGrant,
		input: z.infer<typeof suggestionRequest>,
	): Promise<boolean>;
	reserve(
		grant: Pick<TurnBoxGrant, "userId" | "sessionId">,
		tokens: number,
	): Promise<{ ok: boolean; message?: string }>;
	authorizeModel(grant: TurnBoxGrant): Promise<TurnBoxModelAuthorization>;
	/**
	 * One turn port (turn-box-protocol.ts `boxPortArgs`) for the turn the grant
	 * names; `args` are already validated. `served: false` when this edge has no
	 * handler for the op (answered 501). Handlers take the user, chat and turn
	 * from the turn row, never from `args`.
	 */
	port(
		turn: ApiTurn,
		op: BoxPortOp,
		args: unknown,
	): Promise<{ served: true; result: unknown } | { served: false }>;
}

/** Where a box downloads its program: gzip, checked against `sha256` of the inflated file. */
export type TurnBoxBundle = {
	readonly url: string;
	readonly sha256: string;
	readonly version: string;
};

export type TurnBoxEdgeDeps = {
	readonly publicKey: string;
	readonly privateKey: string;
	readonly boxUsers: ReadonlySet<string>;
	/** Users whose local chats may run on their computers (YTIMESY_LOCAL_DEVICES); none when absent. */
	readonly deviceUsers?: ReadonlySet<string>;
	/** Whether a user is on the local-first rollout (YTIMESY_LOCAL_FIRST); the environment's list when absent. */
	readonly localFirst?: (userId: string) => boolean;
	/** Whether a user is on the local-only rollout (YTIMESY_LOCAL_ONLY; it also needs local-first); the environment's list when absent. */
	readonly localOnly?: (userId: string) => boolean;
	readonly ops: TurnBoxEdgeOps;
	readonly replay: TurnBoxReplayGuard;
	/** Hands a verified socket upgrade to the chat's Durable Object. */
	readonly forwardSocket: (
		grant: TurnBoxGrant,
		request: Request,
	) => Promise<Response>;
	/** Serves a verified box's own socket (register and claim as frames); absent: 404. */
	readonly forwardLinkSocket?: (
		identity: TurnBoxIdentity,
		request: Request,
	) => Promise<Response>;
	/** Counts one Worker request for the user's budget meter (optional). */
	readonly countRequest?: (userId: string | null) => void;
	/** The `vm/*` endpoints (turn-box-vm-routes.ts); absent: they answer 404. */
	readonly vm?: TurnBoxVmOps;
	/** Tells the owner a chat gave up on its machine (default: alertMachineCannotStart). */
	readonly machineCannotStart?: (sessionId: string) => Promise<void>;
	/**
	 * Who STS says signed an enrollment request (its instance id), or null;
	 * absent: enrollment is off (docs/turn-runner-boxes.md, "Enrollment").
	 */
	readonly enroll?: (headers: unknown) => Promise<string | null>;
	/**
	 * The origin base URLs handed to boxes at register (private address
	 * first): YTIMESY_ORIGIN_URLS. Absent or empty: boxes use the Worker.
	 */
	readonly origins?: () => readonly string[];
	/** Where this box claims its turns (YTIMESY_CLAIM_ORIGIN_URLS); empty: where its other calls go. */
	readonly claimOrigins?: (boxId: string) => readonly string[];
	/** The box program to download (a short-lived link and its checksum); absent: none is served. */
	readonly bundle?: () => Promise<TurnBoxBundle | null>;
	readonly upstream?: typeof fetch;
	/** Test hook: the pause between a long-polled claim's looks at the queue. */
	readonly sleep?: (ms: number) => Promise<void>;
	readonly now?: () => number;
	readonly log?: (message: string, detail: Record<string, unknown>) => void;
};

const edgeSecrets = z.object({
	TURN_BOX_EDGE_PRIVATE_KEY: z.string().min(40),
	TURN_BOX_EDGE_PUBLIC_KEY: z.string().min(40),
});

/** The configured keys and users, or null while the feature is off or half-configured. */
export function turnBoxEdgeConfig(
	env: Record<string, unknown>,
	flag: string | undefined = typeof env.YTIMESY_BOX_TURN_USERS === "string"
		? env.YTIMESY_BOX_TURN_USERS
		: process.env.YTIMESY_BOX_TURN_USERS,
	deviceFlag: string | undefined = typeof env.YTIMESY_LOCAL_DEVICES === "string"
		? env.YTIMESY_LOCAL_DEVICES
		: process.env.YTIMESY_LOCAL_DEVICES,
) {
	const boxUsersSet = boxTurnUsers(flag);
	const deviceUsersSet = localDeviceUsers(deviceFlag);
	// On when boxes or local devices are enabled for anyone.
	if (boxUsersSet.size === 0 && deviceUsersSet.size === 0)
		return { status: 404 as const };
	const secrets = edgeSecrets.safeParse(env);
	if (!secrets.success) return { status: 503 as const };
	return {
		status: 200 as const,
		publicKey: secrets.data.TURN_BOX_EDGE_PUBLIC_KEY,
		privateKey: secrets.data.TURN_BOX_EDGE_PRIVATE_KEY,
		boxUsers: boxUsersSet,
		deviceUsers: deviceUsersSet,
	};
}

/** The device a grant's runner id names (`device.<id>`), or null for a box. */
export function grantDeviceId(boxId: string) {
	const id = boxId.startsWith("device.") ? boxId.slice(7) : "";
	return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

export function isTurnBoxEdgePath(path: string) {
	return (
		path === TURN_BOX_API_PREFIX || path.startsWith(`${TURN_BOX_API_PREFIX}/`)
	);
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const refuse = (
	error:
		| "unauthorized"
		| "forbidden"
		| "lease-lost"
		| "bad-request"
		| "too-large"
		| "unavailable"
		| "not-served",
	status: number,
	/** Which check refused (an op name, never a value). */
	check?: string,
) => json(check ? { error, check } : { error }, status);

/** Largest clock difference accepted on a claim (replay window). */
const CLAIM_SKEW_MS = 60_000;

async function gzip(text: string) {
	const stream = new Blob([text])
		.stream()
		.pipeThrough(new CompressionStream("gzip"));
	return new Response(stream).arrayBuffer();
}

export async function routeTurnBoxEdge(
	request: Request,
	deps: TurnBoxEdgeDeps,
): Promise<Response> {
	const now = deps.now ?? Date.now;
	const log = deps.log ?? ((m, d) => console.warn(m, d));
	const path = new URL(request.url).pathname;
	const drop = () => request.body?.cancel().catch(() => undefined);
	const deviceUsers = deps.deviceUsers ?? new Set<string>();
	/** A grant's runner still counts: its box registered, or its device the user's and unrevoked. */
	const runnerActive = (grant: TurnBoxGrant) => {
		const deviceId = grantDeviceId(grant.boxId);
		return deviceId
			? deps.ops.deviceActive(grant.userId, deviceId)
			: deps.ops.boxActive(grant.boxId);
	};

	// A user's own computer (docs/local-execution.md): its device identity
	// claims only that user's turns queued for that device.
	if (
		path === TURN_BOX_PATHS.deviceClaim ||
		path === TURN_BOX_PATHS.deviceRegister ||
		path === TURN_BOX_PATHS.deviceStart ||
		path === TURN_BOX_PATHS.deviceMove ||
		path === TURN_BOX_PATHS.deviceLocalFirst
	) {
		if (request.method !== "POST") return new Response(null, { status: 405 });
		const device = await verifyDeviceIdentity(
			deps.publicKey,
			presentedTurnBoxToken(request.headers),
			now(),
		);
		deps.countRequest?.(device?.userId ?? null);
		if (!device) {
			await drop();
			return refuse("unauthorized", 401);
		}
		const body = await readJson(request);
		if (body === undefined) return refuse("too-large", 413);
		if (path === TURN_BOX_PATHS.deviceLocalFirst) {
			// A revoked device learns nothing; a user without local devices is simply off.
			if (!(await deps.ops.deviceActive(device.userId, device.deviceId)))
				return refuse("forbidden", 403);
			const on =
				(deviceUsers.has("*") || deviceUsers.has(device.userId)) &&
				(deps.localFirst ?? ((id) => localFirstEnabledFor(id)))(device.userId);
			// Local-only adds to local-first: an answer without the field means off.
			const only =
				on &&
				(deps.localOnly ?? ((id) => localOnlyEnabledFor(id)))(device.userId);
			return json({ localFirst: on, ...(only ? { localOnly: true } : {}) });
		}
		if (!(deviceUsers.has("*") || deviceUsers.has(device.userId)))
			return refuse("forbidden", 403);
		try {
			if (path === TURN_BOX_PATHS.deviceRegister) {
				const input = deviceRegisterRequest.safeParse(body ?? {});
				if (!input.success) return refuse("bad-request", 400);
				return (await deps.ops.registerDevice(
					device.userId,
					device.deviceId,
					input.data,
				))
					? json({
							ok: true,
							...(input.data.readPaidSetting && deps.ops.askBeforePaid
								? { askBeforePaid: await deps.ops.askBeforePaid(device.userId) }
								: {}),
							...(input.data.readPaidSetting && deps.ops.switchesModels
								? {
										switchesModels: await deps.ops.switchesModels(
											device.userId,
										),
									}
								: {}),
						})
					: refuse("forbidden", 403);
			}
			if (path === TURN_BOX_PATHS.deviceMove) {
				const input = deviceMoveRequest.safeParse(body ?? {});
				if (!input.success) return refuse("bad-request", 400);
				if (!deps.ops.deviceMove) return refuse("not-served", 404);
				if (!(await deps.ops.deviceActive(device.userId, device.deviceId)))
					return refuse("forbidden", 403);
				// Only a user on the local-only rollout: the others keep the old flip.
				const only = (deps.localOnly ?? ((id) => localOnlyEnabledFor(id)))(
					device.userId,
				);
				if (!only)
					return json({
						ok: false,
						code: "not-local-only",
						message: "This account keeps its chats on the server.",
					});
				return json(
					await deps.ops.deviceMove(device.userId, device.deviceId, input.data),
				);
			}
			if (path === TURN_BOX_PATHS.deviceStart) {
				// The turn id is the idempotency key (a repeat finds its turn), so a
				// replayed request needs no nonce; the device checks are a claim's.
				const input = deviceStartRequest.safeParse(body ?? {});
				if (!input.success) return refuse("bad-request", 400);
				if (!deps.ops.startDeviceSend) return refuse("not-served", 404);
				if (!(await deps.ops.deviceActive(device.userId, device.deviceId)))
					return refuse("forbidden", 403);
				const outcome = await deps.ops.startDeviceSend(
					device.userId,
					device.deviceId,
					input.data,
				);
				if (!outcome.ok)
					return json({
						ok: false,
						code: outcome.code,
						message: outcome.message,
					});
				const turn = outcome.turn;
				const leaseId = turn.lease_id as string;
				const grant = await issueTurnBoxGrant(
					deps.privateKey,
					{
						userId: turn.user_id,
						sessionId: turn.session_id,
						turnId: turn.id,
						leaseId,
						boxId: deviceRunnerId(device.deviceId),
					},
					now(),
				);
				const verified = await verifyTurnBoxGrant(deps.publicKey, grant, now());
				return json({
					ok: true,
					turn: identityOf(turn, leaseId),
					grant,
					grantExpiresAt: verified?.expiresAt ?? now(),
					messageCount: outcome.messageCount,
					...(outcome.contentHome ? { contentHome: outcome.contentHome } : {}),
				});
			}
			// Single use, like a box's claim.
			const nonce = request.headers.get("x-ytimesy-nonce") ?? "";
			const stamp = Number(request.headers.get("x-ytimesy-ts"));
			if (
				!/^[a-f0-9]{16,64}$/.test(nonce) ||
				!Number.isFinite(stamp) ||
				Math.abs(now() - stamp) > CLAIM_SKEW_MS ||
				!deps.replay.consume(
					`device-claim:${device.deviceId}:${nonce}`,
					now() + 2 * CLAIM_SKEW_MS,
					now(),
				)
			)
				return refuse("unauthorized", 401);
			if (!(await deps.ops.deviceActive(device.userId, device.deviceId)))
				return refuse("forbidden", 403);
			const turn = await deps.ops.claimDevice(device.userId, device.deviceId);
			if (!turn) return new Response(null, { status: 204 });
			const leaseId = turn.lease_id as string;
			const grant = await issueTurnBoxGrant(
				deps.privateKey,
				{
					userId: turn.user_id,
					sessionId: turn.session_id,
					turnId: turn.id,
					leaseId,
					boxId: deviceRunnerId(device.deviceId),
				},
				now(),
			);
			const verified = await verifyTurnBoxGrant(deps.publicKey, grant, now());
			return json({
				turn: identityOf(turn, leaseId),
				grant,
				grantExpiresAt: verified?.expiresAt ?? now(),
			});
		} catch (error) {
			// Why, never a value: the error's name and message, cut short.
			log("Device edge request failed.", {
				path,
				name: error instanceof Error ? error.name : typeof error,
				message: error instanceof Error ? error.message.slice(0, 300) : "",
			});
			return refuse("unavailable", 503);
		}
	}

	// An EC2 box's first call: proof of its instance role (STS), answered with an
	// identity for that instance. A revoked instance id is refused.
	if (path === TURN_BOX_PATHS.enroll) {
		if (!deps.enroll) {
			await drop();
			return new Response(null, { status: 404 });
		}
		if (request.method !== "POST") return new Response(null, { status: 405 });
		deps.countRequest?.(null);
		const body = await readJson(request);
		if (body === undefined) return refuse("too-large", 413);
		try {
			const boxId = await deps.enroll(
				(body as { headers?: unknown } | null)?.headers,
			);
			if (!boxId) return refuse("unauthorized", 401);
			if (!(await deps.ops.boxActive(boxId))) return refuse("forbidden", 403);
			return Response.json(
				{
					identity: await issueTurnBoxIdentity(
						deps.privateKey,
						{ boxId },
						now(),
					),
				},
				{ headers: { "cache-control": "no-store" } },
			);
		} catch {
			log("Turn box enrollment failed.", { path });
			return refuse("unavailable", 503);
		}
	}

	// A new box's program: by identity alone, so a box can start before it has
	// registered. A revoked box is given nothing.
	if (path === TURN_BOX_PATHS.bundle) {
		if (request.method !== "GET") return new Response(null, { status: 405 });
		const identity = await verifyTurnBoxIdentity(
			deps.publicKey,
			presentedTurnBoxToken(request.headers),
			now(),
		);
		deps.countRequest?.(null);
		if (!identity) return refuse("unauthorized", 401);
		try {
			if (!(await deps.ops.boxActive(identity.boxId)))
				return refuse("forbidden", 403);
			const bundle = await deps.bundle?.();
			return bundle ? json(bundle) : refuse("not-served", 404);
		} catch {
			log("Turn box bundle request failed.", { path });
			return refuse("unavailable", 503);
		}
	}

	// The box's own socket: one upgrade request, then register and claim travel
	// as frames (turn-box-tunnel.ts) instead of a request each.
	if (path === TURN_BOX_PATHS.link) {
		if (!deps.forwardLinkSocket) {
			await drop();
			return new Response(null, { status: 404 });
		}
		if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
			return new Response(null, { status: 426 });
		const identity = await verifyTurnBoxIdentity(
			deps.publicKey,
			presentedTurnBoxToken(request.headers),
			now(),
		);
		deps.countRequest?.(null);
		if (!identity) return refuse("unauthorized", 401);
		try {
			if (!(await deps.ops.boxActive(identity.boxId)))
				return refuse("forbidden", 403);
		} catch {
			return refuse("unavailable", 503);
		}
		return deps.forwardLinkSocket(identity, request);
	}

	// Box identity endpoints.
	if (path === TURN_BOX_PATHS.claim || path === TURN_BOX_PATHS.register) {
		if (request.method !== "POST") return new Response(null, { status: 405 });
		const identity = await verifyTurnBoxIdentity(
			deps.publicKey,
			presentedTurnBoxToken(request.headers),
			now(),
		);
		deps.countRequest?.(null);
		if (!identity) {
			await drop();
			return refuse("unauthorized", 401);
		}
		const body = await readJson(request);
		if (body === undefined) return refuse("too-large", 413);
		try {
			if (path === TURN_BOX_PATHS.register) {
				const input = registerRequest.safeParse(body);
				if (!input.success) return refuse("bad-request", 400);
				const { refreshIdentity, ...heartbeat } = input.data;
				if (!(await deps.ops.register(identity.boxId, heartbeat)))
					return refuse("forbidden", 403);
				const latest = await latestBoxVersion(deps, now());
				const extra: {
					latestVersion?: string;
					restartApproved?: boolean;
					origins?: readonly string[];
					claimOrigins?: readonly string[];
				} = latest ? { latestVersion: latest } : {};
				// Always present while configured, so a box holding an address that
				// is gone is told the current one (or none) at its next heartbeat.
				if (deps.origins) extra.origins = deps.origins();
				if (deps.claimOrigins)
					extra.claimOrigins = deps.claimOrigins(identity.boxId);
				if (latest && heartbeat.version && heartbeat.version !== latest) {
					// Bookkeeping never blocks: without an answer the box restarts as before.
					const approved = await deps.ops
						.restartApproved?.(identity.boxId, latest)
						.catch(() => undefined);
					if (approved !== undefined) extra.restartApproved = approved;
				}
				if (!refreshIdentity) return json({ ok: true, ...extra });
				const signingTime = now();
				const remaining = identity.expiresAt - signingTime;
				if (remaining <= 0) return refuse("unauthorized", 401);
				if (remaining > TURN_BOX_IDENTITY_REFRESH_MS)
					return json({ ok: true, ...extra });
				const replacement = await issueTurnBoxIdentity(
					deps.privateKey,
					{ boxId: identity.boxId },
					signingTime,
				);
				return Response.json(
					{ ok: true, identity: replacement, ...extra },
					{ headers: { "cache-control": "no-store" } },
				);
			}
			const input = claimRequest.safeParse(body);
			if (!input.success) return refuse("bad-request", 400);
			// A claim is single-use: fresh timestamp and a nonce never seen.
			const nonce = request.headers.get("x-ytimesy-nonce") ?? "";
			const stamp = Number(request.headers.get("x-ytimesy-ts"));
			if (
				!/^[a-f0-9]{16,64}$/.test(nonce) ||
				!Number.isFinite(stamp) ||
				Math.abs(now() - stamp) > CLAIM_SKEW_MS ||
				!deps.replay.consume(
					`claim:${identity.boxId}:${nonce}`,
					now() + 2 * CLAIM_SKEW_MS,
					now(),
				)
			)
				return refuse("unauthorized", 401);
			if (!(await deps.ops.boxActive(identity.boxId)))
				return refuse("forbidden", 403);
			let turn = await deps.ops.claim(input.data.perUserLimit);
			// A long poll: look again until something is queued or the wait ends.
			const waits = Math.floor(
				(input.data.waitMs ?? 0) / TURN_BOX_CLAIM_RECHECK_MS,
			);
			for (let wait = 0; !turn && wait < waits; wait++) {
				// Woken at once by a turn queued in this process (turn-queue-signal.ts).
				await (
					deps.sleep ??
					((ms) => waitForTurnQueued(ms, request.signal ?? undefined))
				)(TURN_BOX_CLAIM_RECHECK_MS);
				if (request.signal?.aborted) break;
				turn = await deps.ops.claim(input.data.perUserLimit);
			}
			if (!turn) return new Response(null, { status: 204 });
			const leaseId = turn.lease_id;
			// The box went away while the queue was read: nobody would hear of this
			// turn, and it would sit out its lease (45 s). Another box takes it now.
			if (request.signal?.aborted) {
				if (leaseId)
					await deps.ops.releaseClaim(turn.id, leaseId).catch(() => undefined);
				return new Response(null, { status: 204 });
			}
			if (
				!leaseId ||
				!(deps.boxUsers.has("*") || deps.boxUsers.has(turn.user_id))
			) {
				// Not enabled for this user: back to the queue, not a stranded turn.
				if (leaseId)
					await deps.ops.releaseClaim(turn.id, leaseId).catch(() => undefined);
				return new Response(null, { status: 204 });
			}
			// A box is sent the turn's own items and, for a Claude Code turn, the
			// last messages only (the history route), so the chat's size never
			// keeps a turn off a box. Two cases still go to the chat's object,
			// never stranded on a box:
			// - a turn that is not Claude Code whose model messages (counted in
			//   the database, history_bytes, with none of them carried by the
			//   claim; a claim that does carry them is measured here) are near
			//   what a box may be sent: the loop needs them whole;
			// - a row still holding the whole transcript as an array (queued
			//   before the chat-items shape): a box cannot write against it.
			const historyBytes = isClaudeCodeRevision(turn.connection_revision)
				? 0
				: (turn.history_bytes ?? JSON.stringify(turn.messages ?? []).length);
			const reason =
				turn.items_whole === true
					? "whole-items"
					: historyBytes > TURN_BOX_HANDOFF_HISTORY_BYTES
						? "long-messages"
						: null;
			if (reason && deps.ops.handToObject) {
				console.info("Turn handed to its chat's object instead of a box.", {
					turnId: turn.id,
					reason,
				});
				await deps.ops.handToObject(turn).catch(() => undefined);
				return new Response(null, { status: 204 });
			}
			const grant = await issueTurnBoxGrant(
				deps.privateKey,
				{
					userId: turn.user_id,
					sessionId: turn.session_id,
					turnId: turn.id,
					leaseId,
					boxId: identity.boxId,
				},
				now(),
			);
			const verified = await verifyTurnBoxGrant(deps.publicKey, grant, now());
			await deps.ops.noteStarted?.(turn).catch(() => undefined);
			return json({
				turn: identityOf(turn, leaseId),
				grant,
				grantExpiresAt: verified?.expiresAt ?? now(),
			});
		} catch {
			log("Turn box edge identity request failed.", { path });
			return refuse("unavailable", 503);
		}
	}

	// Grant endpoints.
	const grant = await verifyTurnBoxGrant(
		deps.publicKey,
		presentedTurnBoxToken(request.headers) ??
			request.headers.get("x-api-key") ??
			request.headers.get("x-goog-api-key"),
		now(),
	);
	deps.countRequest?.(grant?.userId ?? null);
	if (path.startsWith(`${TURN_BOX_PATHS.model}/`)) {
		return proxyTurnBoxModel(request, {
			publicKey: deps.publicKey,
			now: now(),
			upstream: deps.upstream,
			log,
			// The step's prompt tokens, as the loop reserves them (about
			// bytes / 3 plus 24k for the reply), taken here so a model call needs
			// no separate reserve request.
			reserve: async (verified, bytes) =>
				(await deps.ops.reserve(verified, Math.ceil(bytes / 3) + 24_000)).ok,
			// A device's turn reaches its model with the user's own login, never here.
			authorize: async (verified) =>
				!grantDeviceId(verified.boxId) &&
				(await deps.ops.boxActive(verified.boxId))
					? deps.ops.authorizeModel(verified)
					: (log("Turn box model authorization refused.", {
							reason: "box-inactive",
						}),
						{ kind: "refused", status: 403 }),
		});
	}
	if (!grant) {
		await drop();
		return refuse("unauthorized", 401);
	}
	if (path === TURN_BOX_PATHS.socket) {
		if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
			return new Response(null, { status: 426 });
		return deps.forwardSocket(grant, request);
	}

	if (isTurnBoxVmPath(path)) {
		// A device works in its own folder: it has no cloud machine.
		if (!deps.vm || grantDeviceId(grant.boxId)) {
			await drop();
			return new Response(null, { status: 404 });
		}
		return routeTurnBoxVm(request, grant, {
			boxUsers: deps.boxUsers,
			ops: deps.ops,
			vm: deps.vm,
			log,
		});
	}

	// Sent after finalize: the running-lease check below would refuse it.
	if (path === TURN_BOX_PATHS.suggestion && request.method === "POST") {
		const input = suggestionRequest.safeParse(await readJson(request));
		if (!input.success) return refuse("bad-request", 400);
		const saved = await deps.ops.suggestion?.(grant, input.data);
		return saved ? json({ ok: true }) : refuse("lease-lost", 409);
	}

	const routes = new Set<string>([
		TURN_BOX_PATHS.renew,
		TURN_BOX_PATHS.checkpoint,
		TURN_BOX_PATHS.progress,
		TURN_BOX_PATHS.finalize,
		TURN_BOX_PATHS.history,
		TURN_BOX_PATHS.reserve,
		TURN_BOX_PATHS.cancel,
		TURN_BOX_PATHS.port,
	]);
	if (!routes.has(path) || request.method !== "POST") {
		await drop();
		return new Response(null, { status: 404 });
	}
	const body = await readJson(request);
	if (body === undefined) return refuse("too-large", 413);
	try {
		// The lease check every endpoint starts with: the turn must be running
		// under exactly the grant's lease and belong to the grant's user and chat.
		// Every endpoint but `history` needs only who the turn is, never its
		// messages and items (megabytes on a long chat, up to 8 MB for the Y²
		// chat): read whole they held the edge's two database connections for
		// seconds and a renewal waited past its timeout (2026-11-24: two turns
		// died on it), and a renewal every 15 s read the whole row from Postgres
		// each time (4.2 GB on 2026-11-23, 3.4 GB on 2026-11-24). Columns each
		// handler uses, all in the identity row:
		//   renew, cancel          id, lease_id, user_id, session_id
		//   reserve                (grant only)
		//   checkpoint, progress   id, lease_id, user_id, session_id, items_from
		//                          (the writers send what they write: the turn's
		//                          own items from the row's items_from, which
		//                          planItemsWrite splices into the chat)
		//   finalize               the same plus model_id; a helper checker's
		//                          report reads the final messages the box sends
		//   port, vm routes        id, lease_id, user_id, session_id, settings
		//   history                the identity too: its answer is read by
		//                          ops.history, which returns the turn's own
		//                          items and (Claude Code) the last messages
		const light = deps.ops.loadOwnedIdentity;
		// A renewal and a port also check the box is not revoked: that read
		// needs only the grant, so it goes beside the lease check (one database
		// round trip less on every port call; answered after it, as before).
		const checksBox =
			path === TURN_BOX_PATHS.renew || path === TURN_BOX_PATHS.port;
		const boxActive = checksBox ? runnerActive(grant) : undefined;
		boxActive?.catch(() => {});
		// A device's progress, checkpoint and finalize also stop once it is
		// revoked: asked once per few seconds, not for every message.
		const deviceId = grantDeviceId(grant.boxId);
		const checksDevice =
			deviceId !== null &&
			(path === TURN_BOX_PATHS.checkpoint ||
				path === TURN_BOX_PATHS.progress ||
				path === TURN_BOX_PATHS.finalize);
		const deviceOk =
			checksDevice && deviceId
				? deviceCheckFor(deps.ops)(`${grant.userId}:${deviceId}`, now(), () =>
						deps.ops.deviceActive(grant.userId, deviceId),
					)
				: undefined;
		deviceOk?.catch(() => {});
		const turn = await (light
			? deps.ops.loadOwnedIdentity?.(grant)
			: deps.ops.loadOwned(grant));
		if (!turn) return refuse("lease-lost", 409);
		if (deviceOk && !(await deviceOk)) return refuse("forbidden", 403);

		if (path === TURN_BOX_PATHS.renew) {
			if (!(await boxActive)) return refuse("forbidden", 403);
			const renewed = await deps.ops.renew(turn);
			if (!renewed)
				return json({
					renewed: false,
					cancelRequested: await deps.ops.cancelRequested(turn),
					inbox: false,
				});
			let replacement: { grant: string; grantExpiresAt: number } | undefined;
			// One replacement per grant: a replayed grant gets the renewal but no new life.
			if (
				grant.expiresAt - now() < TURN_BOX_GRANT_REFRESH_MS &&
				deps.replay.consume(`grant:${grant.nonce}`, grant.expiresAt, now())
			) {
				// A fresh lifetime: passing the old grant whole copied its expiry,
				// so a "replacement" died with it and every box turn longer than
				// ten minutes lost its grant (Nov 23).
				const next = await issueTurnBoxGrant(
					deps.privateKey,
					{
						userId: grant.userId,
						sessionId: grant.sessionId,
						turnId: grant.turnId,
						leaseId: grant.leaseId,
						boxId: grant.boxId,
					},
					now(),
				);
				const parsed = await verifyTurnBoxGrant(deps.publicKey, next, now());
				if (parsed)
					replacement = { grant: next, grantExpiresAt: parsed.expiresAt };
			}
			return json({
				renewed: true,
				cancelRequested: false,
				inbox: false,
				...(deps.ops.sentMessageWaiting?.(turn) ? { sent: true } : {}),
				...replacement,
			});
		}
		if (path === TURN_BOX_PATHS.cancel) {
			const stopped = await deps.ops.cancelRequested(turn);
			// Stop: the turn's scoped VM identity goes with it.
			if (stopped) await releaseTurnBoxVmIdentity(deps.vm, turn);
			return json({ cancelRequested: stopped });
		}
		if (path === TURN_BOX_PATHS.port) {
			// A revoked box or device reaches nothing, whatever lease it still holds.
			if (!(await boxActive)) return refuse("forbidden", 403);
			const call = portRequest.safeParse(body);
			if (!call.success || !Object.hasOwn(boxPortArgs, call.data.op))
				return refuse("bad-request", 400);
			const op = call.data.op as BoxPortOp;
			const args = boxPortArgs[op].safeParse(call.data.args ?? {});
			if (!args.success) return refuse("bad-request", 400);
			try {
				const done = await deps.ops.port(turn, op, args.data);
				return done.served
					? json({ ok: true, result: done.result ?? null })
					: refuse("not-served", 501);
			} catch (error) {
				if (error instanceof ApiTurnCancelled)
					return json({ ok: false, reason: "cancelled" }, 409);
				if (error instanceof TurnBoxPortForbidden) {
					// Which check refused (an op name, never a value).
					log("Turn box port refused.", {
						op: opOf(body),
						check: error.message.slice(0, 120),
						stack: (error.stack ?? "")
							.split("\n")
							.slice(1, 4)
							.join(" | ")
							.slice(0, 400),
					});
					return refuse("forbidden", 403, error.op.slice(0, 120));
				}
				if (error instanceof Error && /lease was lost/i.test(error.message))
					return json({ ok: false, reason: "lease-lost" }, 409);
				throw error;
			}
		}

		if (path === TURN_BOX_PATHS.history) {
			const input = historyRequest.safeParse(body);
			if (!input.success) return refuse("bad-request", 400);
			// The turn's own items and the messages it needs (the last ones for a
			// Claude Code turn); the chat's megabytes stay in the database.
			// A row that holds the whole transcript (no items_from) cannot be
			// served: the box would have nothing to write against.
			if (!turn.items_from) return refuse("not-served", 501);
			const effective = turnFailover(turn.failover)?.route;
			const claude = isClaudeCodeRevision(
				effective ? effective.connectionRevision : turn.connection_revision,
			);
			const found = await deps.ops.history(turn, {
				version: input.data.version,
				...(claude ? { messageTail: TURN_BOX_CLAUDE_MESSAGE_TAIL } : {}),
			});
			if (!found) return refuse("lease-lost", 409);
			if (found.notModified)
				return json({ notModified: true, version: found.version });
			const text = JSON.stringify({
				notModified: false,
				version: found.version,
				messages: found.messages,
				messagesFrom: found.messagesFrom,
				itemsFrom: turn.items_from,
				items: found.items,
			});
			if (text.length > TURN_BOX_MAX_HISTORY_BYTES)
				return refuse("too-large", 413);
			return new Response(await gzip(text), {
				headers: {
					"content-type": "application/json",
					"content-encoding": "gzip",
					"cache-control": "no-store",
				},
				// The body is already gzip: without "manual" the Workers runtime
				// compresses it again for the content-encoding header, and the
				// box, decoding one layer, reads gzip bytes as JSON.
				encodeBody: "manual",
			} as ResponseInit);
		}
		if (path === TURN_BOX_PATHS.reserve) {
			const input = reserveRequest.safeParse(body);
			if (!input.success) return refuse("bad-request", 400);
			const reserved = await deps.ops.reserve(grant, input.data.tokens);
			return json(
				reserved.ok
					? { ok: true }
					: { ok: false, reason: "budget", message: reserved.message },
				reserved.ok ? 200 : 429,
			);
		}

		// Writes. The writers' SQL repeats the lease predicate (where id=$1 and
		// lease_id=$2 and state='running' and fresh), so a turn that changed
		// owner between the load above and the write is still refused.
		const failed = async () =>
			(await deps.ops.cancelRequested(turn))
				? json({ ok: false, reason: "cancelled" }, 409)
				: json({ ok: false, reason: "lease-lost" }, 409);
		// A write carries only the turn's own items, starting at the item its row
		// names (`from`): the edge splices them into the chat at that item
		// (planItemsWrite). Anything else would replace the chat with a slice, so
		// it is refused before any write.
		const ownItems = (data: {
			from: string;
			items: readonly { id?: unknown }[];
		}) =>
			!!turn.items_from &&
			data.from === turn.items_from &&
			data.items[0]?.id === data.from;
		try {
			// A chat whose content stays on its computer (local-first phase 3): its
			// writes are state only; a body that carries items is read for its shape
			// and never stored (the ops write the lease and the state).
			const contentFree = turn.content_home === "device";
			if (path === TURN_BOX_PATHS.checkpoint) {
				const input = checkpointRequest.safeParse(body);
				if (!input.success || (!contentFree && !ownItems(input.data)))
					return refuse("bad-request", 400);
				await deps.ops.checkpoint(turn, input.data);
				// A checkpoint is proof of life: it renews the lease too (one more
				// statement at the edge, no Worker request), so the box skips its
				// own renewal right after one.
				const renewed = await deps.ops.renew(turn).catch(() => false);
				return json({
					ok: true,
					renewed,
					...(renewed && deps.ops.sentMessageWaiting?.(turn)
						? { sent: true }
						: {}),
				});
			}
			if (path === TURN_BOX_PATHS.progress) {
				const input = progressRequest.safeParse(body);
				if (!input.success || (!contentFree && !ownItems(input.data)))
					return refuse("bad-request", 400);
				await deps.ops.progress(turn, input.data.items);
				return json({ ok: true });
			}
			const input = finalizeRequest.safeParse(body);
			if (!input.success || (!contentFree && !ownItems(input.data)))
				return refuse("bad-request", 400);
			const state = await deps.ops.finalize(turn, input.data);
			if (state !== null) await releaseTurnBoxVmIdentity(deps.vm, turn);
			// The box gave the chat up: its machine start is refused for good.
			if (
				state === "failed" &&
				input.data.items?.some(
					(item) =>
						item.kind === "error" &&
						item.message === MACHINE_CANNOT_START_MESSAGE,
				)
			)
				await (deps.machineCannotStart ?? alertMachineCannotStart)(
					turn.session_id,
				);
			return state === null
				? json({ ok: false, reason: "lease-lost", state: null }, 409)
				: json({ ok: true, state });
		} catch (error) {
			if (error instanceof ApiTurnCancelled)
				return json({ ok: false, reason: "cancelled" }, 409);
			if (error instanceof Error && /lease was lost/i.test(error.message))
				return failed();
			throw error;
		}
	} catch (error) {
		// Why, never a value: the error's name and message, cut short.
		log("Turn box edge request failed.", {
			path,
			...(path === TURN_BOX_PATHS.port && opOf(body) ? { op: opOf(body) } : {}),
			name: error instanceof Error ? error.name : typeof error,
			message: error instanceof Error ? error.message.slice(0, 300) : "",
		});
		return refuse("unavailable", 503);
	}
}

function opOf(body: unknown) {
	const op = (body as { op?: unknown } | null)?.op;
	const inner = (body as { args?: { op?: unknown; dep?: unknown } } | null)
		?.args;
	return typeof op === "string"
		? `${op}${typeof inner?.op === "string" ? `:${inner.op}` : ""}${typeof inner?.dep === "string" ? `:${inner.dep}` : ""}`
		: undefined;
}

function identityOf(turn: ApiTurn, leaseId: string): TurnBoxTurnIdentity {
	return {
		id: turn.id,
		session_id: turn.session_id,
		user_id: turn.user_id,
		connection_id: turn.connection_id,
		connection_revision: turn.connection_revision,
		model_id: turn.model_id,
		lease_id: leaseId,
		settings: turn.settings,
		failover: turn.failover,
		run_attempts: turn.run_attempts ?? 0,
	};
}

/** The row's version for the box's cache: its last write (updated_at). */
export function versionOf(turn: ApiTurn) {
	const value = (turn as { updated_at?: unknown }).updated_at;
	if (value instanceof Date) return value.toISOString();
	return typeof value === "string" ? value : "0";
}

/**
 * The JSON body, `{}` when empty, or undefined when it is over the limit. A
 * box gzips a large one (a long chat's history): the compressed body is held
 * to the usual limit and what it inflates to, to a larger one.
 */
async function readJson(request: Request): Promise<unknown> {
	try {
		const text =
			request.headers.get("content-encoding") === "gzip"
				? new TextDecoder("utf-8", { fatal: true }).decode(
						await readBoundedRequestBytes(
							{
								body: new Blob([
									(await readBoundedRequestBytes(
										request,
										TURN_BOX_MAX_BODY_BYTES,
									)) as BlobPart,
								])
									.stream()
									.pipeThrough(new DecompressionStream("gzip")),
							},
							TURN_BOX_MAX_INFLATED_BYTES,
						),
					)
				: await readBoundedRequestBody(request, TURN_BOX_MAX_BODY_BYTES);
		return text ? JSON.parse(text) : {};
	} catch (error) {
		return error instanceof SyntaxError ? null : undefined;
	}
}

/** The published program's version, read at most once a minute per isolate (plain data, no I/O kept). */
let latestBox: { version: string | null; at: number } | null = null;
const LATEST_BOX_TTL_MS = 60_000;

async function latestBoxVersion(
	deps: Pick<TurnBoxEdgeDeps, "bundle">,
	at: number,
): Promise<string | null> {
	if (!deps.bundle) return null;
	if (latestBox && at - latestBox.at < LATEST_BOX_TTL_MS)
		return latestBox.version;
	const version = await deps
		.bundle()
		.then((bundle) => bundle?.version ?? null)
		.catch(() => latestBox?.version ?? null);
	latestBox = { version, at };
	return version;
}

/** Tests only. */
export function forgetLatestBoxVersionForTests() {
	latestBox = null;
}

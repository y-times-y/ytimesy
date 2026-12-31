import {
	presentedTurnBoxToken,
	type TurnBoxGrant,
	type TurnBoxIdentity,
	type TurnBoxReplayGuard,
	verifyTurnBoxGrant,
	verifyTurnBoxIdentity,
} from "../../domain/turn-box-grant";
import {
	isTunnelTurnPath,
	TURN_BOX_TUNNEL_LINK_PATHS,
} from "../../domain/turn-box-tunnel";
import type { ApiTurn } from "../adapters/api-turns";
import { createTurnBoxEdgeOps } from "../adapters/turn-box-edge";
import { createTurnBoxVmOps } from "../adapters/turn-box-vm-edge";
import { parseEdgeUrls } from "../jobs/turn-box-endpoints";
import type { ClaudeCallBoxSide } from "./claude-relay";
import { claudeCallBoxSide } from "./claude-relay-postgres";
import type { EdgeExecutorEnvironment } from "./environment";
import { turnBoxBundleFromR2 } from "./turn-box-bundle";
import { awsEnrollmentConfig, verifiedInstanceId } from "./turn-box-enroll";
import { routeTurnBoxEdge, turnBoxEdgeConfig } from "./turn-box-routes";
import {
	serveTurnBoxLinkSocket,
	serveTurnBoxSocket,
	type TurnBoxWorkerSocket,
} from "./turn-box-socket";
import type { TunnelServerOptions } from "./turn-box-tunnel";

type EdgeOpsOptions = NonNullable<Parameters<typeof createTurnBoxEdgeOps>[1]>;
export type TurnBoxScope = <T>(run: () => Promise<T>) => Promise<T>;

/**
 * Everything the thin-client box API needs from the process that serves it,
 * so one wiring (this file) serves both the edge Worker (turn-box-worker.ts:
 * Hyperdrive scopes, Durable Object calls, WebSocketPair) and the Node origin
 * (src/server/origin: the process pool, signed calls to the Worker, `ws`).
 * This module imports nothing from `cloudflare:workers`.
 */
export interface TurnBoxHost {
	/** Configuration (keys, users, enrollment account), as a record. */
	readonly config: Record<string, unknown>;
	readonly replay: TurnBoxReplayGuard;
	/** One request's database scope (and background job binding). */
	requestScope(): TurnBoxScope;
	/** One box socket's own database scope, closed when the socket does. */
	socketScope(): { scope: TurnBoxScope; close: () => Promise<void> };
	readonly vmEnv: Pick<EdgeExecutorEnvironment, "USER_HUBS">;
	/** Starts queued chat turns in their objects now (inside a scope). */
	admit(scope: TurnBoxScope): Promise<void>;
	claudePlacement(turn: ApiTurn, candidate: string): Promise<string>;
	noteChat: NonNullable<EdgeOpsOptions["noteChat"]>;
	/** Tells the chat's object a box turn made progress, so its open pages show it now (absent: they hear at the turn's end). */
	noteProgress?: EdgeOpsOptions["noteProgress"];
	/** Wraps the request in the Codex subscription egress (the Worker's binding); absent: run as is. */
	withEgress?<T>(run: () => Promise<T>): Promise<T> | T;
	/** A server socket end and the 101 response that hands its client end to the peer. */
	socketPair(): { client: unknown; server: TurnBoxWorkerSocket };
	upgraded(client: unknown): Response;
}

/**
 * The entry for the thin-client box API (docs/turn-runner-boxes.md): 404
 * unless YTIMESY_BOX_TURN_USERS is set, 503 until the edge signing keys are
 * configured. Models, claims, writes and the socket upgrade are routed by
 * routeTurnBoxEdge; each database call runs in its own request scope.
 */
export function routeTurnBoxHost(
	request: Request,
	host: TurnBoxHost,
	/** A box socket's own scope: its tunnelled calls share the socket's connections. */
	socketScope?: TurnBoxScope,
): Promise<Response> | Response {
	const config = turnBoxEdgeConfig(host.config);
	if (config.status !== 200)
		return new Response(null, { status: config.status });
	const scope = socketScope ?? host.requestScope();
	const vm = createTurnBoxVmOps(scope, host.vmEnv);
	const run = () => routeTurnBox(request, host, config, scope, vm);
	return host.withEgress ? host.withEgress(run) : run();
}

function routeTurnBox(
	request: Request,
	host: TurnBoxHost,
	config: Extract<ReturnType<typeof turnBoxEdgeConfig>, { status: 200 }>,
	scope: TurnBoxScope,
	vm: ReturnType<typeof createTurnBoxVmOps>,
) {
	const enrollment = awsEnrollmentConfig(host.config);
	const ops = turnBoxOps(host, scope, vm);
	return routeTurnBoxEdge(request, {
		publicKey: config.publicKey,
		privateKey: config.privateKey,
		boxUsers: config.boxUsers,
		// Computers running their users' local chats (YTIMESY_LOCAL_DEVICES).
		deviceUsers: config.deviceUsers,
		ops,
		vm,
		bundle: turnBoxBundleFromR2,
		...(enrollment
			? { enroll: (headers) => verifiedInstanceId(headers, enrollment) }
			: {}),
		replay: host.replay,
		origins: () => parseEdgeUrls(host.config.YTIMESY_ORIGIN_URLS),
		claimOrigins: (boxId) => {
			const boxes = String(host.config.YTIMESY_CLAIM_ORIGIN_BOXES ?? "")
				.split(",")
				.map((id) => id.trim());
			return boxes.includes("*") || boxes.includes(boxId)
				? parseEdgeUrls(host.config.YTIMESY_CLAIM_ORIGIN_URLS)
				: [];
		},
		// Every box socket ends HERE, so a turn's progress, renewals and
		// Claude tool relay never wake the chat's Durable Object. The socket
		// holds one database scope for its life (host.socketScope).
		forwardSocket: async (grant) => {
			const own = host.socketScope();
			return acceptTurnBoxSocketHere(
				host,
				grant,
				turnBoxOps(host, own.scope, createTurnBoxVmOps(own.scope, host.vmEnv)),
				claudeCallBoxSide(own.scope),
				tunnelOptions(
					host,
					{
						allowed: isTunnelTurnPath,
						authorize: (headers) =>
							grantMatches(config.publicKey, grant, headers),
					},
					own.scope,
				),
				own.close,
			);
		},
		// The box's own socket: register and claim as frames, not a request each.
		forwardLinkSocket: async (identity) => {
			const own = host.socketScope();
			return acceptTurnBoxLinkSocketHere(
				host,
				tunnelOptions(
					host,
					{
						allowed: (pathname) => TURN_BOX_TUNNEL_LINK_PATHS.has(pathname),
						authorize: (headers) =>
							identityMatches(config.publicKey, identity, headers),
					},
					own.scope,
				),
				own.close,
			);
		},
	});
}

function turnBoxOps(
	host: TurnBoxHost,
	scope: TurnBoxScope,
	vm: ReturnType<typeof createTurnBoxVmOps>,
) {
	return createTurnBoxEdgeOps(scope, {
		machines: () => vm.machines,
		// A Claude Code turn's runner stays the one its chat is pinned to.
		claudePlacement: (turn, candidate) => host.claudePlacement(turn, candidate),
		admit: () => host.admit(scope),
		noteChat: (turn, turnStatus, items) =>
			host.noteChat(turn, turnStatus, items),
		noteProgress: host.noteProgress,
	});
}

/**
 * A tunnelled call is answered by the same entry an HTTP request reaches (so
 * its lease, revocation and replay checks are the route's own); `authorize`
 * only keeps one socket from carrying another turn's or box's credentials.
 */
function tunnelOptions(
	host: TurnBoxHost,
	own: Pick<TunnelServerOptions, "allowed" | "authorize">,
	socketScope: TurnBoxScope,
): TunnelServerOptions {
	return {
		...own,
		handle: async (request) => routeTurnBoxHost(request, host, socketScope),
		log: (message, detail) => console.warn(message, detail),
	};
}

async function grantMatches(
	publicKey: string,
	expected: TurnBoxGrant,
	headers: Headers,
) {
	const presented = await verifyTurnBoxGrant(
		publicKey,
		presentedTurnBoxToken(headers) ??
			headers.get("x-api-key") ??
			headers.get("x-goog-api-key"),
	);
	return (
		!!presented &&
		presented.turnId === expected.turnId &&
		presented.leaseId === expected.leaseId &&
		presented.sessionId === expected.sessionId &&
		presented.userId === expected.userId &&
		presented.boxId === expected.boxId
	);
}

async function identityMatches(
	publicKey: string,
	expected: TurnBoxIdentity,
	headers: Headers,
) {
	const presented = await verifyTurnBoxIdentity(
		publicKey,
		presentedTurnBoxToken(headers),
	);
	return !!presented && presented.boxId === expected.boxId;
}

/** A box's own socket, served by this process: it carries only register and claim. */
function acceptTurnBoxLinkSocketHere(
	host: TurnBoxHost,
	tunnel: TunnelServerOptions,
	onClose: () => Promise<void>,
) {
	const { client, server } = host.socketPair();
	serveTurnBoxLinkSocket(server, tunnel, onClose);
	return host.upgraded(client);
}

/** The box's progress and renewal socket, served from Postgres (never the chat's object). */
function acceptTurnBoxSocketHere(
	host: TurnBoxHost,
	grant: TurnBoxGrant,
	ops: ReturnType<typeof createTurnBoxEdgeOps>,
	relay: ClaudeCallBoxSide,
	tunnel: TunnelServerOptions,
	onClose: () => Promise<void>,
) {
	const { client, server } = host.socketPair();
	serveTurnBoxSocket(
		server,
		{
			userId: grant.userId,
			sessionId: grant.sessionId,
			turnId: grant.turnId,
			leaseId: grant.leaseId,
			boxId: grant.boxId,
		},
		() => ops,
		(message, detail) => console.warn(message, detail),
		relay,
		tunnel,
		onClose,
	);
	return host.upgraded(client);
}

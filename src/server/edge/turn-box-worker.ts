import { modelConversationName } from "../../domain/model-conversation-routing";
import {
	presentedTurnBoxToken,
	type TurnBoxGrant,
	type TurnBoxIdentity,
	TurnBoxReplayGuard,
	verifyTurnBoxGrant,
	verifyTurnBoxIdentity,
} from "../../domain/turn-box-grant";
import {
	isTunnelTurnPath,
	TURN_BOX_TUNNEL_LINK_PATHS,
} from "../../domain/turn-box-tunnel";
import { withCodexSubscriptionEgress } from "../adapters/codex-subscription-transport";
import { createTurnBoxEdgeOps } from "../adapters/turn-box-edge";
import { createTurnBoxVmOps } from "../adapters/turn-box-vm-edge";
import { admitQueuedTurns, startBackgroundJob } from "./background-jobs";
import type { ClaudeCallBoxSide } from "./claude-relay";
import { claudeCallBoxSide } from "./claude-relay-postgres";
import { durableObjectLocation } from "./durable-object-location";
import type { EdgeExecutorEnvironment } from "./environment";
import { turnBoxBundleFromR2 } from "./turn-box-bundle";
import { awsEnrollmentConfig, verifiedInstanceId } from "./turn-box-enroll";
import { routeTurnBoxEdge, turnBoxEdgeConfig } from "./turn-box-routes";
import { turnBoxRequestScope, turnBoxSocketScope } from "./turn-box-scope";
import {
	serveTurnBoxLinkSocket,
	serveTurnBoxSocket,
	turnBoxWorkerSocketPair,
} from "./turn-box-socket";
import type { TunnelServerOptions } from "./turn-box-tunnel";

const replay = new TurnBoxReplayGuard();
const asRecord = (env: EdgeExecutorEnvironment) =>
	env as unknown as Record<string, unknown>;

/**
 * The Worker's entry for the thin-client box API (docs/turn-runner-boxes.md):
 * 404 unless YTIMESY_BOX_TURN_USERS is set, 503 until the edge signing keys
 * are configured. Models, claims, writes and the socket upgrade are routed
 * by routeTurnBoxEdge; each database call runs in its own request scope.
 */
export function routeTurnBoxWorker(
	request: Request,
	env: EdgeExecutorEnvironment,
	/** A box socket's own scope: its tunnelled calls share the socket's pool. */
	socketScope?: Scope,
): Promise<Response> | Response {
	const config = turnBoxEdgeConfig(asRecord(env));
	if (config.status !== 200)
		return new Response(null, { status: config.status });
	const scope =
		socketScope ??
		turnBoxRequestScope(env.HYPERDRIVE.connectionString, (job) =>
			startBackgroundJob(env, job).then(() => undefined),
		);
	const vm = createTurnBoxVmOps(scope, env);
	// A subscription turn's model request leaves from here (the edge holds
	// the OAuth tokens): over the same Codex egress the Durable Object uses.
	return withCodexSubscriptionEgress(
		(input, options) => env.CODEX_EGRESS.fetch(input, options),
		() => routeTurnBox(request, env, config, scope, vm),
	);
}

function routeTurnBox(
	request: Request,
	env: EdgeExecutorEnvironment,
	config: Extract<ReturnType<typeof turnBoxEdgeConfig>, { status: 200 }>,
	scope: Scope,
	vm: ReturnType<typeof createTurnBoxVmOps>,
) {
	const enrollment = awsEnrollmentConfig(asRecord(env));
	const ops = turnBoxOps(env, scope, vm);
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
		replay,
		// Every box socket ends HERE, so a turn's progress, renewals and
		// Claude tool relay never wake the chat's Durable Object. The socket
		// holds one database scope for its life (turnBoxSocketScope).
		forwardSocket: async (grant) => {
			const own = ownScope(env);
			return acceptTurnBoxSocketHere(
				grant,
				turnBoxOps(env, own.scope, createTurnBoxVmOps(own.scope, env)),
				claudeCallBoxSide(own.scope),
				tunnelOptions(
					env,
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
			const own = ownScope(env);
			return acceptTurnBoxLinkSocketHere(
				tunnelOptions(
					env,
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

type Scope = <T>(run: () => Promise<T>) => Promise<T>;

/** One box socket's database scope (closed when the socket does). */
function ownScope(env: EdgeExecutorEnvironment) {
	return turnBoxSocketScope(env.HYPERDRIVE.connectionString, (job) =>
		startBackgroundJob(env, job).then(() => undefined),
	);
}

function turnBoxOps(
	env: EdgeExecutorEnvironment,
	scope: Scope,
	vm: ReturnType<typeof createTurnBoxVmOps>,
) {
	return createTurnBoxEdgeOps(scope, {
		machines: () => vm.machines,
		// A Claude Code turn's runner stays the one its chat is pinned to.
		claudePlacement: (turn, candidate) =>
			env.MODEL_CONVERSATIONS.getByName(
				modelConversationName({
					userId: turn.user_id,
					sessionId: turn.session_id,
				}),
				durableObjectLocation(),
			).claudeRunnerPlacement(candidate),
		admit: () => scope(() => admitQueuedTurns(env)),
		noteChat: (turn, turnStatus, items) =>
			env.MODEL_CONVERSATIONS.getByName(
				modelConversationName({
					userId: turn.user_id,
					sessionId: turn.session_id,
				}),
				durableObjectLocation(),
			).noteBoxTurn({
				userId: turn.user_id,
				sessionId: turn.session_id,
				turnId: turn.id,
				leaseId: turn.lease_id ?? "",
				turnStatus,
				items: items as never,
			}),
	});
}

/**
 * A tunnelled call is answered by the same Worker entry an HTTP request
 * reaches (so its lease, revocation and replay checks are the route's own);
 * `authorize` only keeps one socket from carrying another turn's or box's
 * credentials.
 */
function tunnelOptions(
	env: EdgeExecutorEnvironment,
	own: Pick<TunnelServerOptions, "allowed" | "authorize">,
	socketScope: Scope,
): TunnelServerOptions {
	return {
		...own,
		handle: async (request) => routeTurnBoxWorker(request, env, socketScope),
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

/** A box's own socket, served by this Worker: it carries only register and claim. */
function acceptTurnBoxLinkSocketHere(
	tunnel: TunnelServerOptions,
	onClose: () => Promise<void>,
) {
	const { client, server } = turnBoxWorkerSocketPair();
	serveTurnBoxLinkSocket(server, tunnel, onClose);
	return new Response(null, { status: 101, webSocket: client } as ResponseInit);
}

/** The box's progress and renewal socket, served by this Worker from Postgres (never the chat's object). */
function acceptTurnBoxSocketHere(
	grant: TurnBoxGrant,
	ops: ReturnType<typeof createTurnBoxEdgeOps>,
	relay: ClaudeCallBoxSide,
	tunnel: TunnelServerOptions,
	onClose: () => Promise<void>,
) {
	const { client, server } = turnBoxWorkerSocketPair();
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
	return new Response(null, { status: 101, webSocket: client } as ResponseInit);
}

/** In the chat's Durable Object: the grant of a socket upgrade for THIS chat, or the refusal. */
export async function verifiedTurnBoxSocketGrant(
	request: Request,
	env: EdgeExecutorEnvironment,
	expectedName: (name: string) => boolean,
): Promise<TurnBoxGrant | Response> {
	const config = turnBoxEdgeConfig(asRecord(env));
	if (config.status !== 200)
		return new Response(null, { status: config.status });
	if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
		return new Response(null, { status: 426 });
	const grant = await verifyTurnBoxGrant(
		config.publicKey,
		presentedTurnBoxToken(request.headers),
	);
	if (!grant || !expectedName(modelConversationName(grant)))
		return new Response(null, { status: 401 });
	return grant;
}

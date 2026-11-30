import { modelConversationName } from "../../domain/model-conversation-routing";
import {
	presentedTurnBoxToken,
	type TurnBoxGrant,
	TurnBoxReplayGuard,
	verifyTurnBoxGrant,
} from "../../domain/turn-box-grant";
import {
	TURN_BOX_PATHS,
	TURN_BOX_RELAY_QUERY,
} from "../../domain/turn-box-protocol";
import { withCodexSubscriptionEgress } from "../adapters/codex-subscription-transport";
import { createTurnBoxEdgeOps } from "../adapters/turn-box-edge";
import { createTurnBoxVmOps } from "../adapters/turn-box-vm-edge";
import { admitQueuedTurns, startBackgroundJob } from "./background-jobs";
import { durableObjectLocation } from "./durable-object-location";
import type { EdgeExecutorEnvironment } from "./environment";
import { turnBoxBundleFromR2 } from "./turn-box-bundle";
import { awsEnrollmentConfig, verifiedInstanceId } from "./turn-box-enroll";
import { routeTurnBoxEdge, turnBoxEdgeConfig } from "./turn-box-routes";
import { turnBoxRequestScope } from "./turn-box-scope";
import { serveTurnBoxSocket, turnBoxWorkerSocketPair } from "./turn-box-socket";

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
): Promise<Response> | Response {
	const config = turnBoxEdgeConfig(asRecord(env));
	if (config.status !== 200)
		return new Response(null, { status: config.status });
	const scope = turnBoxRequestScope(env.HYPERDRIVE.connectionString, (job) =>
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
	scope: <T>(run: () => Promise<T>) => Promise<T>,
	vm: ReturnType<typeof createTurnBoxVmOps>,
) {
	const enrollment = awsEnrollmentConfig(asRecord(env));
	const ops = createTurnBoxEdgeOps(scope, {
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
	return routeTurnBoxEdge(request, {
		publicKey: config.publicKey,
		privateKey: config.privateKey,
		boxUsers: config.boxUsers,
		ops,
		vm,
		bundle: turnBoxBundleFromR2,
		...(enrollment
			? { enroll: (headers) => verifiedInstanceId(headers, enrollment) }
			: {}),
		replay,
		forwardSocket: (grant, upgrade) =>
			// Only a Claude Code turn's relay socket ends in the chat's Durable
			// Object (claude-relay.ts); every other box socket ends HERE, so a
			// turn's progress and renewals never wake the object.
			new URL(upgrade.url).search === `?${TURN_BOX_RELAY_QUERY}`
				? env.MODEL_CONVERSATIONS.getByName(
						modelConversationName(grant),
						durableObjectLocation(),
					).fetch(
						new Request(`https://chat.internal${TURN_BOX_PATHS.socket}`, {
							headers: upgrade.headers,
						}),
					)
				: acceptTurnBoxSocketHere(grant, ops),
	});
}

/** The box's progress and renewal socket, served by this Worker from Postgres (never the chat's object). */
function acceptTurnBoxSocketHere(
	grant: TurnBoxGrant,
	ops: ReturnType<typeof createTurnBoxEdgeOps>,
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

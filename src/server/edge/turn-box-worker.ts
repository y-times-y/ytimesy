import { modelConversationName } from "../../domain/model-conversation-routing";
import {
	presentedTurnBoxToken,
	type TurnBoxGrant,
	TurnBoxReplayGuard,
	verifyTurnBoxGrant,
} from "../../domain/turn-box-grant";
import { withCodexSubscriptionEgress } from "../adapters/codex-subscription-transport";
import {
	jobExecutionContext,
	withJobExecutionContext,
} from "./background-job-context";
import { admitQueuedTurns, startBackgroundJob } from "./background-jobs";
import { durableObjectLocation } from "./durable-object-location";
import type { EdgeExecutorEnvironment } from "./environment";
import { routeTurnBoxHost, type TurnBoxHost } from "./turn-box-host";
import { turnBoxEdgeConfig } from "./turn-box-routes";
import { turnBoxRequestScope, turnBoxSocketScope } from "./turn-box-scope";
import { turnBoxWorkerSocketPair } from "./turn-box-socket";

const replay = new TurnBoxReplayGuard();
const asRecord = (env: EdgeExecutorEnvironment) =>
	env as unknown as Record<string, unknown>;

/** The edge Worker as the box API's host: Hyperdrive scopes, the chat's Durable Object, WebSocketPair. */
function workerHost(env: EdgeExecutorEnvironment): TurnBoxHost {
	// Kept from the request: a box's socket messages run outside its async
	// context, and a job started without it waits for the minute's cron (a
	// finished subagent's report did, 2026-12-30).
	const invocation = jobExecutionContext();
	const dispatch = (job: Parameters<typeof startBackgroundJob>[1]) =>
		withJobExecutionContext(invocation, () =>
			startBackgroundJob(env, job).then(() => undefined),
		);
	const chat = (turn: { user_id: string; session_id: string }) =>
		env.MODEL_CONVERSATIONS.getByName(
			modelConversationName({
				userId: turn.user_id,
				sessionId: turn.session_id,
			}),
			durableObjectLocation(),
		);
	return {
		config: asRecord(env),
		replay,
		requestScope: () =>
			turnBoxRequestScope(env.HYPERDRIVE.connectionString, dispatch),
		socketScope: () =>
			turnBoxSocketScope(env.HYPERDRIVE.connectionString, dispatch),
		vmEnv: env,
		admit: (scope) => scope(() => admitQueuedTurns(env)),
		claudePlacement: (turn, candidate) =>
			chat(turn).claudeRunnerPlacement(candidate),
		noteProgress: (turn) =>
			chat(turn).noteBoxProgress({
				userId: turn.user_id,
				sessionId: turn.session_id,
				turnId: turn.id,
				leaseId: turn.lease_id ?? "",
			}),
		noteChat: (turn, turnStatus, items) =>
			chat(turn).noteBoxTurn({
				userId: turn.user_id,
				sessionId: turn.session_id,
				turnId: turn.id,
				leaseId: turn.lease_id ?? "",
				turnStatus,
				items: items as never,
			}),
		// A subscription turn's model request leaves from here (the edge holds
		// the OAuth tokens): over the same Codex egress the Durable Object uses.
		withEgress: (run) =>
			withCodexSubscriptionEgress(
				(input, options) => env.CODEX_EGRESS.fetch(input, options),
				run,
			),
		socketPair: turnBoxWorkerSocketPair,
		upgraded: (client) =>
			new Response(null, { status: 101, webSocket: client } as ResponseInit),
	};
}

/**
 * The Worker's entry for the thin-client box API (docs/turn-runner-boxes.md):
 * see routeTurnBoxHost. The Node origin serves the same routes through the
 * same host wiring (src/server/origin).
 */
export function routeTurnBoxWorker(
	request: Request,
	env: EdgeExecutorEnvironment,
	/** A box socket's own scope: its tunnelled calls share the socket's pool. */
	socketScope?: <T>(run: () => Promise<T>) => Promise<T>,
): Promise<Response> | Response {
	return routeTurnBoxHost(request, workerHost(env), socketScope);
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

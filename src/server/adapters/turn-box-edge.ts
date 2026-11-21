import { isXaiDirectEndpoint } from "#/domain/model-connection";
import { subscriptionTurnSettings } from "#/domain/subscription-turn";
import type { TurnBoxGrant } from "#/domain/turn-box-grant";
import type { TurnBoxModelAuthorization } from "#/domain/turn-box-model-proxy";
import {
	type BoxPortArgs,
	type BoxPortOp,
	TurnBoxPortForbidden,
} from "#/domain/turn-box-protocol";
import { xaiSubscriptionFetch } from "../auth/xai-subscription";
import type { TurnBoxEdgeOps } from "../edge/turn-box-routes";
import { connectionApiKey } from "../services/model-connections";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { modelConcurrencyLimits } from "./agent-capacity";
import {
	apiTurnCancelRequested,
	apiTurnLeaseFreshSql,
	checkpointApiTurn,
	claimApiTurn,
	claimDeviceTurn,
	finalizeApiTurn,
	publishApiTurnProgress,
	readRunningApiTurn,
	releaseClaimedApiTurn,
	renewApiTurn,
} from "./api-turns";
import { reserveApiTokens } from "./api-usage-budget";
import { CODEX_BACKEND } from "./codex-subscription-runtime";
import { subscriptionFetch } from "./codex-subscription-transport";
import { database } from "./database";
import { localDeviceActive, touchLocalDevice } from "./local-devices";
import { loadModelConnection } from "./model-connections";
import {
	afterBoxTurnSettled,
	afterDeviceTurnSettled,
} from "./turn-box-edge-work";
import { turnBoxPort } from "./turn-box-port-handlers";
import {
	registerTurnRunnerBox,
	turnRunnerBoxActive,
} from "./turn-runner-boxes";

/**
 * The edge's database side of the thin-client API for turn runner boxes.
 * It only composes the existing lease-checked writers of api-turns.ts (the
 * SQL predicate stays where it is: `where id=$1 and lease_id=$2 and
 * state='running' and not cancel_requested and heartbeat fresh`); the one
 * statement here is the cheap read the model proxy makes per request.
 * `scope` opens the request's database scope (withDatabaseScope) around each
 * call, as the Claude Code routes do.
 */
/**
 * Ports that act on the chat's cloud machine. A local chat's device does
 * these itself, in its worktree (docs/local-execution.md); the edge refuses
 * them for a device's turn.
 */
export const DEVICE_LOCAL_PORTS: ReadonlySet<BoxPortOp> = new Set<BoxPortOp>([
	"otherRunningTurnOnMachine",
	"writeSecretsToVm",
	"commitTurn",
	"ensureCodePoint",
]);

/** Ports only a device holding the turn may call (its own chat's secrets). */
export const DEVICE_ONLY_PORTS: ReadonlySet<BoxPortOp> = new Set<BoxPortOp>([
	"deviceProjectSecrets",
	"deviceSaveSecret",
	"deviceRefusedPush",
	"deviceMarkPushRequested",
]);

export function createTurnBoxEdgeOps(
	scope: <T>(run: () => Promise<T>) => Promise<T>,
	options: { readonly machines?: () => WorkspaceMachines } = {},
): TurnBoxEdgeOps {
	return {
		boxActive: (boxId) => scope(() => turnRunnerBoxActive(boxId)),
		deviceActive: (userId, deviceId) =>
			scope(() => localDeviceActive(userId, deviceId)),
		registerDevice: (userId, deviceId, input) =>
			scope(() => touchLocalDevice(userId, deviceId, input)),
		claimDevice: (userId, deviceId) =>
			scope(() => claimDeviceTurn(userId, deviceId)),
		register: (boxId, input) =>
			scope(() => registerTurnRunnerBox({ id: boxId, ...input })),
		claim: (perUserLimit) =>
			scope(() => {
				const limits = modelConcurrencyLimits();
				return claimApiTurn(
					perUserLimit ?? limits.perUser,
					limits.fleet,
					"node",
				);
			}),
		releaseClaim: (turnId, leaseId) =>
			scope(async () => {
				await releaseClaimedApiTurn(turnId, leaseId, "node");
			}),
		loadOwned: (grant) =>
			scope(async () => {
				const turn = await readRunningApiTurn(grant.turnId, grant.leaseId);
				return turn &&
					turn.lease_id === grant.leaseId &&
					turn.user_id === grant.userId &&
					turn.session_id === grant.sessionId
					? turn
					: null;
			}),
		renew: (turn) => scope(() => renewApiTurn(turn)),
		checkpoint: (turn, input) =>
			scope(() =>
				checkpointApiTurn(turn, input.messages, input.items, input.failover),
			),
		progress: (turn, items) =>
			scope(async () => {
				await publishApiTurnProgress(turn, items);
			}),
		finalize: (turn, input) =>
			scope(async () => {
				const saved = await finalizeApiTurn(
					turn,
					input.state,
					input.items,
					input.messages,
				);
				// What the Durable Object's turn does after it is settled and needs
				// the account key (the push, the queued message): the edge does it.
				const machines = options.machines;
				// A local chat's work stays in its worktree on the user's
				// computer: nothing to push from here (docs/local-execution.md).
				if (
					machines &&
					turn.executor !== "device" &&
					(saved === "completed" || (saved === "cancelled" && input.publish))
				)
					await afterBoxTurnSettled(
						turn,
						{
							state: saved,
							items: input.items,
							publish: input.publish === true,
						},
						{ machines },
					);
				if (saved && turn.executor === "device")
					await afterDeviceTurnSettled(
						turn,
						{
							state: saved,
							...(input.report ? { report: input.report } : {}),
						},
						machines ? { machines } : {},
					);
				return saved;
			}),
		cancelRequested: (turn) => scope(() => apiTurnCancelRequested(turn)),
		reserve: (grant, tokens) =>
			scope(async () => {
				try {
					await reserveApiTokens(grant.userId, grant.sessionId, tokens);
					return { ok: true };
				} catch (error) {
					return {
						ok: false,
						message:
							error instanceof Error ? error.message.slice(0, 300) : "refused",
					};
				}
			}),
		authorizeModel: (grant) => scope(() => authorizeTurnBoxModel(grant, scope)),
		port: (turn, op, args) =>
			// A device has no cloud machine: the ports that act on one are its own.
			(turn.executor === "device" && DEVICE_LOCAL_PORTS.has(op)) ||
			(turn.executor !== "device" && DEVICE_ONLY_PORTS.has(op))
				? Promise.reject(new TurnBoxPortForbidden("machine"))
				: scope(() =>
						turnBoxPort(turn, op, args as BoxPortArgs<typeof op>, {
							machines: options.machines,
						}),
					),
	};
}

/**
 * The turn's own connection while the turn is running under the grant's
 * lease: an API key (decrypted here), a Codex subscription (a turn with no
 * connection and the subscription revision) or a Grok subscription
 * connection. The subscription kinds get a `send` that carries the OAuth
 * tokens, which stay in this process (docs/turn-runner-boxes.md,
 * "Subscription routes"). Claude Code turns never reach the proxy. `scope`
 * opens the database scope again for `send`, which runs after this
 * request's own scope has closed.
 */
export async function authorizeTurnBoxModel(
	grant: TurnBoxGrant,
	scope: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
): Promise<TurnBoxModelAuthorization> {
	const row = (
		await database().query<{
			connection_id: string | null;
			connection_revision: string;
		}>(
			`select connection_id, connection_revision from api_turn where id=$1 and lease_id=$2 and user_id=$3 and session_id=$4
			 and state='running' and not cancel_requested and ${apiTurnLeaseFreshSql()}`,
			[grant.turnId, grant.leaseId, grant.userId, grant.sessionId],
		)
	).rows[0];
	if (!row) return { kind: "refused", status: 401 };
	if (!row.connection_id) {
		// The ChatGPT Codex plan: no connection row, a revision that says so.
		if (!subscriptionTurnSettings(row.connection_revision))
			return { kind: "refused", status: 403 };
		return {
			kind: "ok",
			connectionKind: "subscription",
			subscription: "codex",
			baseUrl: `${CODEX_BACKEND}/codex`,
			send: (url, init) =>
				scope(() =>
					subscriptionFetch(
						grant.userId,
						url.slice(CODEX_BACKEND.length + 1),
						init,
					),
				),
		};
	}
	const connection = await loadModelConnection(grant.userId, row.connection_id);
	if (!connection) return { kind: "refused", status: 403 };
	if (connection.subscription) {
		// SuperGrok: the OAuth bearer replaces the placeholder key, refreshed
		// once on a 401, exactly as the Durable Object's fetch does.
		if (
			connection.subscription.provider !== "xai" ||
			!isXaiDirectEndpoint(connection.baseUrl)
		)
			return { kind: "refused", status: 403 };
		const send = xaiSubscriptionFetch(grant.userId, connection.id, fetch);
		return {
			kind: "ok",
			connectionKind: "subscription",
			subscription: "xai",
			baseUrl: connection.baseUrl,
			send: (url, init) => scope(() => send(url, init)),
		};
	}
	return {
		kind: "ok",
		connectionKind: "key",
		provider: connection.provider,
		baseUrl: connection.baseUrl,
		apiKey: await connectionApiKey(grant.userId, connection),
	};
}

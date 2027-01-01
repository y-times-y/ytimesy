import {
	DEVICE_CONTENT_PORTS,
	deviceContentPortAnswer,
} from "#/domain/device-content-ports";
import { permittedLoadModelOrigin } from "#/domain/load-model-origin";
import { isXaiDirectEndpoint } from "#/domain/model-connection";
import { turnFailover } from "#/domain/model-failover";
import type { SessionItem, SessionTurnStatus } from "#/domain/session-item";
import { subscriptionTurnSettings } from "#/domain/subscription-turn";
import type { TurnBoxGrant } from "#/domain/turn-box-grant";
import type { TurnBoxModelAuthorization } from "#/domain/turn-box-model-proxy";
import {
	type BoxPortArgs,
	type BoxPortOp,
	TurnBoxPortForbidden,
} from "#/domain/turn-box-protocol";
import { settledHubTurnStatus } from "#/domain/user-hub";
import { SessionItemId } from "../../domain/ids";
import { cleanNextSuggestion } from "../../domain/next-suggestion";
import { xaiSubscriptionFetch } from "../auth/xai-subscription";
import type { TurnBoxEdgeOps } from "../edge/turn-box-routes";
import { reportInterruption } from "../services/interruption-monitoring";
import { connectionApiKey } from "../services/model-connections";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { boxTurnHistory } from "./active-turn-history";
import { modelConcurrencyLimits } from "./agent-capacity";
import type { ApiTurn } from "./api-turns";
import {
	apiTurnCancelRequested,
	apiTurnLeaseFreshSql,
	checkpointApiTurn,
	claimApiTurn,
	claimDeviceTurn,
	finalizeApiTurn,
	handClaimedApiTurnToObject,
	publishApiTurnProgress,
	readJustSettledApiTurn,
	readRunningApiTurn,
	readRunningApiTurnIdentity,
	readTurnNoteItems,
	releaseClaimedApiTurn,
	renewApiTurn,
} from "./api-turns";
import { reserveApiTokens } from "./api-usage-budget";
import { CODEX_BACKEND } from "./codex-subscription-runtime";
import { subscriptionFetch } from "./codex-subscription-transport";
import {
	finalizeContentFreeTurn,
	touchContentFreeTurn,
} from "./content-free-turns";
import { database } from "./database";
import { localDeviceActive, touchLocalDevice } from "./local-devices";
import { loadModelConnection } from "./model-connections";
import { forgetModelRefusal } from "./model-refusals";
import { deliverNextSuggestion } from "./next-suggestion-delivery";
import { queuedMessageSentNow } from "./peer-inbox-observation";
import {
	afterBoxTurnSettled,
	afterDeviceTurnSettled,
} from "./turn-box-edge-work";
import { turnBoxPort } from "./turn-box-port-handlers";
import { progressWake } from "./turn-box-progress-wake";
import {
	registerTurnRunnerBox,
	turnRunnerBoxActive,
	turnRunnerBoxMayRestart,
} from "./turn-runner-boxes";

/**
 * The turn as the writers plan a box's write against it. A turn in the
 * chat-items row shape (`items_from`: the id of its first item) is written
 * from that item on (planItemsWrite, which compares what precedes it with the
 * list written by reference): the writers send only the turn's own items and
 * keep the chat's earlier ones in place, the tail or the chat's array. The
 * box sends exactly those, so what precedes the first item is empty; a list
 * that does carry earlier items (the chat's) is planned the same way, its
 * prefix being what the row already holds. A row still holding the whole
 * array (no `items_from`) is written whole, as before.
 */
export function boxWriteTurn(
	turn: ApiTurn,
	items: readonly SessionItem[],
): ApiTurn {
	if (!turn.items_from) return turn;
	const start = items.findIndex((item) => item.id === turn.items_from);
	// Never a write that would replace the chat with a list lacking the turn's
	// first item (the routes refuse that first; this is the last gate).
	if (start < 0) throw new Error("The turn's first item is not in its items.");
	return { ...turn, items: items.slice(0, start) };
}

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
	"writeAttachmentsToVm",
	"commitTurn",
	"ensureCodePoint",
]);

/** Ports only a device holding the turn may call (its own chat's secrets). */
export const DEVICE_ONLY_PORTS: ReadonlySet<BoxPortOp> = new Set<BoxPortOp>([
	"deviceProjectSecrets",
	"deviceSaveSecret",
	"deviceAdopted",
	"deviceCommitAuthor",
	"deviceModels",
	"deviceRefusedPush",
	"deviceMarkPushRequested",
	"deviceMoveState",
	"deviceMoveHistory",
	"deviceMoveAbort",
	"deviceMoveCommit",
]);

export { DEVICE_CONTENT_PORTS };

export function createTurnBoxEdgeOps(
	scope: <T>(run: () => Promise<T>) => Promise<T>,
	options: {
		readonly machines?: () => WorkspaceMachines;
		readonly claudePlacement?: (
			turn: ApiTurn,
			candidate: string,
		) => Promise<string>;
		/**
		 * Starts queued chat turns in their objects now (the admission the
		 * minute's sweep runs): a turn handed to its object does not wait for
		 * that sweep, up to a minute with the chat showing nothing.
		 */
		readonly admit?: () => Promise<void>;
		/** Tells the chat's object a box turn made progress (its open pages show it now); throttled here. */
		readonly noteProgress?: (turn: ApiTurn) => Promise<unknown>;
		/** Tells the chat's object a box turn started or settled (its crew and hub notes). */
		readonly noteChat?: (
			turn: ApiTurn,
			turnStatus: SessionTurnStatus,
			items: readonly SessionItem[],
		) => Promise<unknown>;
	} = {},
): TurnBoxEdgeOps {
	const wakeViewers = progressWake(options.noteProgress);
	const noteChat = (
		turn: ApiTurn,
		turnStatus: SessionTurnStatus,
		items: readonly SessionItem[],
	) =>
		options.noteChat
			? options.noteChat(turn, turnStatus, items).catch(() => {
					console.warn("The chat was not told of its box turn.", {
						turnStatus,
					});
				})
			: Promise.resolve();
	return {
		noteStarted: async (turn) => {
			// A claim carries no history (claimApiTurn "box"): the note needs only
			// the first and the last item, read in the database.
			const items =
				turn.items?.length || !turn.lease_id
					? (turn.items ?? [])
					: await scope(() =>
							readTurnNoteItems(turn.id, turn.lease_id as string),
						).catch(() => []);
			await noteChat(turn, "running", items);
		},
		boxActive: (boxId) => scope(() => turnRunnerBoxActive(boxId)),
		deviceActive: (userId, deviceId) =>
			scope(() => localDeviceActive(userId, deviceId)),
		registerDevice: (userId, deviceId, input) =>
			scope(() => touchLocalDevice(userId, deviceId, input)),
		askBeforePaid: (userId) =>
			scope(async () => {
				const { loadModelFailoverPreferences } = await import(
					"./model-failover-preferences"
				);
				return (await loadModelFailoverPreferences(userId)).askBeforePaid;
			}).catch(() => true),
		switchesModels: (userId) =>
			scope(async () => {
				const { loadModelFailoverPreferences } = await import(
					"./model-failover-preferences"
				);
				return (await loadModelFailoverPreferences(userId)).enabled;
			}).catch(() => true),
		// Moving a local-only chat (docs/design/local-only-chats.md, 4.6).
		deviceMove: async (userId, _deviceId, request) => {
			const [{ deviceMove }, { liveDeviceMovePorts }] = await Promise.all([
				import("../services/device-move-cloud"),
				import("../services/device-move-cloud-live"),
			]);
			return scope(() => deviceMove(liveDeviceMovePorts(), userId, request));
		},
		claimDevice: (userId, deviceId) =>
			scope(() => claimDeviceTurn(userId, deviceId)),
		// A computer's own send (local-first phase 2): the web's send, run as that
		// computer with the turn it named. Loaded on first use (the send is heavy).
		...(options.machines
			? {
					startDeviceSend: async (
						userId: string,
						deviceId: string,
						request: Parameters<
							NonNullable<TurnBoxEdgeOps["startDeviceSend"]>
						>[2],
					) => {
						const machines = options.machines as () => WorkspaceMachines;
						const [{ startDeviceSend }, { liveDeviceStartPorts }] =
							await Promise.all([
								import("../services/device-send-start"),
								import("../services/device-send-start-live"),
							]);
						return scope(() =>
							startDeviceSend(
								{ userId, deviceId, request },
								liveDeviceStartPorts(machines),
							),
						);
					},
				}
			: {}),
		register: (boxId, input) =>
			scope(() => registerTurnRunnerBox({ id: boxId, ...input })),
		restartApproved: (boxId, latest) =>
			scope(() => turnRunnerBoxMayRestart(boxId, latest)),
		claim: (perUserLimit) =>
			scope(() => {
				const limits = modelConcurrencyLimits();
				return claimApiTurn(
					perUserLimit ?? limits.perUser,
					limits.fleet,
					"node",
					undefined,
					[],
					"box",
				).then((turn) => {
					// Pickup latency, for the p95 target (5 s): only a first claim
					// measures the queue (a takeover's created_at is old).
					const waited = (turn as { queue_wait_ms?: number } | null)
						?.queue_wait_ms;
					if (turn && !turn.run_attempts && typeof waited === "number")
						console.info("turn.box_claim_wait", {
							turnId: turn.id,
							waitMs: waited,
						});
					return turn;
				});
			}),
		handToObject: (turn) =>
			scope(async () => {
				const leaseId = turn.lease_id;
				if (!leaseId) return;
				if (!(await handClaimedApiTurnToObject(turn.id, leaseId))) return;
				await options.admit?.().catch(() => {
					console.warn(
						"A handed-over turn waits for the admission sweep; starting it now failed.",
					);
				});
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
		loadOwnedIdentity: (grant) =>
			scope(async () => {
				const turn = await readRunningApiTurnIdentity(
					grant.turnId,
					grant.leaseId,
				);
				return turn &&
					turn.lease_id === grant.leaseId &&
					turn.user_id === grant.userId &&
					turn.session_id === grant.sessionId
					? turn
					: null;
			}),
		history: (turn, input) =>
			scope(async () => {
				if (!turn.items_from || !turn.lease_id) return null;
				return boxTurnHistory(turn.id, turn.lease_id, turn.items_from, {
					...(input.messageTail ? { messageTail: input.messageTail } : {}),
					...(input.version ? { knownVersion: input.version } : {}),
				});
			}),
		renew: (turn) => scope(() => renewApiTurn(turn)),
		// The renewal's own statement read it (observePeerInbox).
		sentMessageWaiting: (turn) => queuedMessageSentNow(turn.session_id),
		checkpoint: (turn, input) =>
			scope(() =>
				turn.content_home === "device"
					? touchContentFreeTurn(turn)
					: checkpointApiTurn(
							boxWriteTurn(turn, input.items),
							input.messages,
							input.items,
							input.failover,
							input.messagesFrom,
						),
			),
		progress: async (turn, items) => {
			if (turn.content_home === "device") {
				await scope(() => touchContentFreeTurn(turn));
				return;
			}
			await scope(async () => {
				await publishApiTurnProgress(boxWriteTurn(turn, items), items);
			});
			await wakeViewers(turn);
		},
		finalize: (turn, input) =>
			scope(async () => {
				if (turn.content_home === "device") {
					// State and counts only: no items, messages or report are stored, and the
					// computer files its own helper reports and starts its own queue.
					const settled = await finalizeContentFreeTurn(
						turn,
						input.state,
						input.usage,
					);
					if (settled) await noteChat(turn, settledHubTurnStatus(settled), []);
					return settled;
				}
				const saved = await finalizeApiTurn(
					boxWriteTurn(turn, input.items),
					input.state,
					input.items,
					input.messages,
					input.messagesFrom,
				);
				// What the chat's own loop tells Y² and the open tabs when a turn ends.
				if (saved)
					await noteChat(turn, settledHubTurnStatus(saved), input.items);
				// The turn server has no database to record its failed turn in. Only
				// what this write settled as failed: a repeat settles nothing, and a
				// turn the person stopped settles as cancelled. A computer's failures
				// are its owner's own (a sign-in, no network), not an alert.
				if (saved === "failed" && turn.executor !== "device")
					await reportInterruption({
						kind: "turn-failed",
						turnId: turn.id,
						sessionId: turn.session_id,
						cause: input.failure ?? "not-given",
						recovered: false,
						userVisible: true,
					});
				// What the Durable Object's turn does after it is settled and needs
				// the account key (the push, the queued message): the edge does it.
				const machines = options.machines;
				// A local chat's work stays in its worktree on the user's
				// computer: nothing to push from here (docs/local-execution.md).
				// However it ended: a stopped or failed turn's next message starts
				// too, and a failed helper is reported to its lead.
				if (machines && turn.executor !== "device" && saved)
					await afterBoxTurnSettled(
						turn,
						{
							state: saved,
							items: input.items,
							messages: input.messages,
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
		suggestion: (grant, input) =>
			scope(async () => {
				const turn = await readJustSettledApiTurn(grant.turnId, grant.leaseId);
				if (
					!turn ||
					turn.user_id !== grant.userId ||
					turn.session_id !== grant.sessionId
				)
					return false;
				await deliverNextSuggestion(turn, {
					item: {
						kind: "userMessage",
						id: SessionItemId(input.itemId),
						text: "",
						...(input.apiUsage ? { apiUsage: input.apiUsage } : {}),
					},
					text: cleanNextSuggestion(input.text ?? ""),
					usage: input.usage,
				});
				return true;
			}),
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
			turn.content_home === "device" && DEVICE_CONTENT_PORTS.has(op)
				? Promise.resolve(deviceContentPortAnswer(op, args))
				: // A device has no cloud machine: the ports that act on one are its own.
					(turn.executor === "device" && DEVICE_LOCAL_PORTS.has(op)) ||
						(turn.executor !== "device" && DEVICE_ONLY_PORTS.has(op))
					? Promise.reject(new TurnBoxPortForbidden("machine"))
					: scope(() =>
							turnBoxPort(turn, op, args as BoxPortArgs<typeof op>, {
								machines: options.machines,
								...(options.claudePlacement
									? { claudePlacement: options.claudePlacement }
									: {}),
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
	const turnRow = (
		await database().query<{
			connection_id: string | null;
			connection_revision: string;
			failover: unknown;
		}>(
			`select connection_id, connection_revision, failover from api_turn where id=$1 and lease_id=$2 and user_id=$3 and session_id=$4
			 and state='running' and not cancel_requested and ${apiTurnLeaseFreshSql()}`,
			[grant.turnId, grant.leaseId, grant.userId, grant.sessionId],
		)
	).rows[0];
	if (!turnRow) return refusedModel("no-running-turn", 401);
	// After a failover the turn runs on its fallback route (the box saved it
	// with its checkpoint), as in the Durable Object. Always one of this
	// user's own connections: loadModelConnection is scoped to the user.
	const switched = turnFailover(turnRow.failover)?.route;
	const row = switched
		? {
				connection_id: switched.connectionId,
				connection_revision: switched.connectionRevision,
			}
		: turnRow;
	if (!row.connection_id) {
		// The ChatGPT Codex plan: no connection row, a revision that says so.
		if (!subscriptionTurnSettings(row.connection_revision))
			return refusedModel("no-connection-or-subscription", 403);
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
	if (!connection) return refusedModel("connection-not-found", 403);
	if (connection.subscription) {
		// SuperGrok: the OAuth bearer replaces the placeholder key, refreshed
		// once on a 401, exactly as the Durable Object's fetch does.
		if (
			connection.subscription.provider !== "xai" ||
			!isXaiDirectEndpoint(connection.baseUrl)
		)
			return refusedModel("xai-subscription-endpoint", 403);
		const send = xaiSubscriptionFetch(grant.userId, connection.id, fetch);
		return {
			kind: "ok",
			connectionKind: "subscription",
			subscription: "xai",
			baseUrl: connection.baseUrl,
			send: (url, init) => scope(() => send(url, init)),
			...servedModel(grant.userId, connection, scope),
		};
	}
	return {
		kind: "ok",
		connectionKind: "key",
		provider: connection.provider,
		baseUrl: connection.baseUrl,
		apiKey: await connectionApiKey(grant.userId, connection),
		...servedModel(grant.userId, connection, scope),
		...extraOrigin(
			permittedLoadModelOrigin(
				grant.userId,
				connection.baseUrl,
				process.env.YTIMESY_LOAD_MODEL_ORIGIN,
			),
		),
	};
}

/** Clears a remembered refusal once its model answers; absent when nothing is remembered. */
const servedModel = (
	userId: string,
	connection: {
		readonly id: string;
		readonly refusedModels?: readonly string[];
	},
	scope: <T>(run: () => Promise<T>) => Promise<T>,
) => {
	const refused = connection.refusedModels;
	return refused?.length
		? {
				served: async (model: string) => {
					if (refused.includes(model))
						await scope(() => forgetModelRefusal(userId, connection.id, model));
				},
			}
		: {};
};

const extraOrigin = (origin: string | undefined) =>
	origin ? { permittedOrigin: origin } : {};

/** A refused model authorization says why in the log (never a key, grant or body). */
const refusedModel = (reason: string, status: 401 | 403 | 429) => {
	console.warn("Turn box model authorization refused.", { reason, status });
	return { kind: "refused", status } as const;
};

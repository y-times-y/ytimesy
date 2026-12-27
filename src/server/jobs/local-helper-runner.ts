import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import type { ModelMessage } from "ai";
import type { LocalProvider } from "#/domain/local-route";
import {
	localRevision,
	localRouteId,
	parseLocalRevision,
	parseLocalRouteId,
} from "#/domain/local-route";
import { queuedUserItem, type SessionItem } from "#/domain/session-item";
import type { TurnBoxTurnIdentity } from "#/domain/turn-box-protocol";
import type { ThreadModel } from "#/domain/y-squared-models";
import {
	type HelperWaits,
	LocalHelperHost,
	type LocalHelperRecord,
	type LocalHelperRoot,
	type LocalHelperStorage,
} from "./local-helpers";
import { type LocalOnlyChatFacts, localOnlyPorts } from "./local-only-ports";
import type { LocalSendRequest } from "./local-send";
import { type LocalProgressEvent, TurnBoxTurnSession } from "./turn-box-client";

/**
 * The runner's side of helpers for chats whose content stays on this computer
 * (docs/local-helpers.md): builds the host over the app's store, gives every
 * local turn the helper overlay, runs a helper's turn as a standalone local
 * turn of its own chat (the same pipeline a local-only chat runs on), and wakes
 * a lead when a report arrives while it is at rest. Nothing here reaches the
 * server: a helper chat has no record there.
 */
export type LocalHelpersLink = {
	/** A local turn is about to run: it gets the helper store, and a lead is made known to it. */
	attach(claimed: TurnBoxTurnSession): Promise<void>;
	/** The turn is over (whatever way): a helper files its report, what waits starts its next turn. */
	detach(claimed: TurnBoxTurnSession): void;
	/** The person stopped this chat: its helpers stop with it. */
	stopTree(chatId: string): void;
	/** The person stopped one helper from the agent panel: false when the chat is not a helper. */
	stopHelper(helperId: string): boolean;
	/** At launch: helpers a closed app left running are marked interrupted (never restarted). */
	markInterrupted(): number;
	/** Whether a chat is a helper (the lists hide it). */
	isHelper(chatId: string): boolean;
	/** At launch: reports a closed app left stored are delivered to their leads. */
	recoverReports(): number;
	/** The person's chat a helper works for; null: not a helper. */
	rootOf(chatId: string): string | null;
	/** What a helper asked to be woken for happened: false when nothing may wake it any more. */
	wake(helperId: string, text: string): boolean;
	/** A wake's message waits for the helper's running turn to end. */
	hasUnreadWake(helperId: string): boolean;
	/** Waiting helpers nothing wakes any more finish and report. */
	releaseStranded(): number;
	/** The helpers that wait to be woken (a launch watches their commands again). */
	waiting(): readonly string[];
	/** Stops the retry timer (the runner is closing). */
	close(): void;
};

export type LocalHelpersInput = {
	readonly userId: string;
	readonly storage: LocalHelperStorage;
	/** A chat's transcript items in the app's store. */
	readonly items: (chatId: string) => readonly unknown[];
	/** A chat's saved model messages (a helper that resumes continues them). */
	readonly messages: (chatId: string) => readonly ModelMessage[];
	/** What the app knows about a chat (the folder it works in); a placement names a new chat's. */
	readonly facts: (
		chatId: string,
		placement?: { readonly projectId: string; readonly folder: string },
	) => LocalOnlyChatFacts;
	/** Runs a started session like the window's own send does (stop registry, counts). */
	readonly run: (session: TurnBoxTurnSession) => Promise<unknown>;
	/** Starts a message of a lead chat (the queue behind a running turn, one at a time). */
	readonly submitLead: (request: LocalSendRequest) => Promise<unknown>;
	/** Tells a chat's turn to stop; false when none runs here. */
	readonly stopChat: (chatId: string) => boolean;
	/** This computer's models, which a helper may start its own helpers on. */
	readonly models?: () => readonly ThreadModel[];
	/** The person's "Ask before using a paid key" (local-only-ports.ts). */
	readonly askBeforePaid?: () => Promise<boolean>;
	readonly onLocalProgress?: (event: LocalProgressEvent) => void;
	/** What wakes the helpers (local-helper-waits.ts). Absent: nothing does here. */
	readonly waits?: HelperWaits;
	/** How often waiting helpers are checked for one nothing wakes any more (default 15 s). */
	readonly strandedMs?: number;
	readonly now?: () => number;
	/** How often a report no lead could take yet is tried again (default 2 s). */
	readonly retryMs?: number;
};

/** Development proofs: YTIMESY_DEBUG_HELPERS=<file> appends one content-free line per helper event (ids and counts only). */
function tracer() {
	const file = process.env.YTIMESY_DEBUG_HELPERS;
	return (event: string, fields: Record<string, unknown> = {}) => {
		if (!file) return;
		try {
			appendFileSync(
				file,
				`${JSON.stringify({ at: Date.now(), event, ...fields })}\n`,
			);
		} catch {
			// A trace is never worth a failure.
		}
	};
}

export function createLocalHelpers(input: LocalHelpersInput): LocalHelpersLink {
	const trace = tracer();
	/** The leads this launch knows, with what a woken turn needs. */
	const leads = new Map<
		string,
		{
			readonly root: LocalHelperRoot;
			readonly settings: TurnBoxTurnIdentity["settings"];
			/** The chat's folder on this computer: asked of its own session, once. */
			readonly folder: () => Promise<string | null>;
		}
	>();
	const progress = input.onLocalProgress;

	const identityOf = (
		helper: LocalHelperRecord,
		options: { readonly reasoning?: string } | undefined,
	): TurnBoxTurnIdentity | null => {
		const route = parseLocalRouteId(helper.listedModelId ?? "");
		if (!route) return null;
		const lead = leads.get(helper.rootId);
		const reasoning = options?.reasoning ?? helper.budget?.reasoning;
		return {
			id: randomUUID(),
			session_id: helper.id,
			user_id: input.userId,
			connection_id: null,
			connection_revision: localRevision(route.provider as LocalProvider),
			model_id: route.modelId,
			lease_id: randomUUID(),
			settings: {
				// The chat's level and speed belong to its model: another model may have neither.
				...(lead?.root.listedModelId === helper.listedModelId
					? (lead?.settings as object | undefined)
					: {}),
				...(reasoning ? { reasoning } : {}),
			} as TurnBoxTurnIdentity["settings"],
			failover: null,
			run_attempts: 0,
		};
	};

	const host: LocalHelperHost = new LocalHelperHost({
		storage: input.storage,
		trace,
		items: input.items,
		...(input.waits ? { waits: input.waits } : {}),
		...(input.now ? { now: input.now } : {}),
		stopTurn: (chatId) => void input.stopChat(chatId),
		runTurn: (helper, text, options) => {
			void (async () => {
				const identity = identityOf(helper, options);
				if (!identity) {
					host.turnEnded(helper.id, {
						stopped: false,
						report: {
							summary: "This helper's model is not one this computer can run.",
							eventType: "failed",
						},
					});
					return;
				}
				// The lead's folder: known to the lead's own session (a registered chat
				// holds only an opaque id; the computer resolves it), asked when needed.
				const folder =
					(await leads
						.get(helper.rootId)
						?.folder()
						.catch(() => null)) ?? input.facts(helper.id).folder;
				const placement = folder
					? { projectId: helper.projectId, folder }
					: undefined;
				const session = TurnBoxTurnSession.standalone(identity, {
					ports: localOnlyPorts({
						userId: input.userId,
						chatId: helper.id,
						facts: () => ({
							...input.facts(helper.id, placement),
							title: helper.title,
						}),
						...(input.models ? { models: input.models } : {}),
						...(input.askBeforePaid
							? { askBeforePaid: input.askBeforePaid }
							: {}),
					}),
					...(progress ? { onLocalProgress: progress } : {}),
					...(input.now ? { now: input.now } : {}),
				});
				const messageId = randomUUID();
				const item = queuedUserItem(text, messageId, undefined, [], "lead");
				if (!item) {
					host.turnEnded(helper.id, { stopped: false });
					return;
				}
				const startedAt = (input.now ?? Date.now)();
				const userItem = {
					...item,
					timing: { ...(item.timing ?? { startedAt }), startedAt },
				} as SessionItem;
				const saved = input.messages(helper.id);
				session.seedHistory(
					{
						messages: [...saved, { role: "user", content: text }],
						items: [userItem],
					},
					userItem.id,
					0,
				);
				await input.run(session).then(
					() => undefined,
					() => undefined,
				);
			})();
		},
		wakeLead: (root, text, ack) => {
			trace("wakeLead", { chat: root.id, len: text.length });
			const lead = leads.get(root.id);
			void input
				.submitLead({
					chatId: root.id,
					text,
					sentBy: "helper",
					modelId: root.listedModelId,
					clientTurnId: randomUUID(),
					...((lead?.settings as { speed?: string } | undefined)?.speed ===
					"fast"
						? { speed: "fast" as const }
						: {}),
				})
				.then((result) => {
					trace("wake", { chat: root.id, result: JSON.stringify(result) });
					const outcome = result as
						| { started?: boolean; queued?: boolean }
						| undefined;
					// Started, or kept in the app's queue (sealed there): taken. Anything
					// else (declined, or the app's send is off for now): the report stays
					// stored and is tried again.
					ack(
						outcome?.started === true
							? "started"
							: outcome?.queued === true
								? "queued"
								: "declined",
					);
				})
				.catch(() => ack("declined"));
		},
	});

	// A report a lead could not take (its send was declined) is tried again.
	const retry = setInterval(() => host.retryWakes(), input.retryMs ?? 2_000);
	retry.unref?.();
	const stranded = setInterval(
		() => host.releaseStranded(),
		input.strandedMs ?? 15_000,
	);
	stranded.unref?.();

	return {
		recoverReports: () => host.recoverPending(),
		close: () => {
			clearInterval(retry);
			clearInterval(stranded);
		},
		rootOf: (chatId) => input.storage.get(chatId)?.rootId ?? null,
		wake: (helperId, text) => host.wake(helperId, text),
		hasUnreadWake: (helperId) => host.hasUnreadWake(helperId),
		releaseStranded: () => host.releaseStranded(),
		waiting: () => host.waiting().map((helper) => helper.id),
		async attach(claimed) {
			const chatId = claimed.turn.session_id;
			const provider = parseLocalRevision(claimed.turn.connection_revision)
				?.provider as LocalProvider | undefined;
			if (!provider) return;
			if (!host.isHelper(chatId)) {
				const facts = input.facts(chatId);
				// The computer's Y² has its own tools; it never delegates through these.
				if (facts.y2) return;
				// Nor does a side chat: it works in Main's checkout, which has no room for its own.
				if (facts.side) return;
				const root: LocalHelperRoot = {
					id: chatId,
					userId: input.userId,
					projectId: facts.projectId ?? "local",
					title: facts.title ?? "ytimesy local chat",
					harness: "api" as never,
					listedModelId: localRouteId(provider, claimed.turn.model_id),
					folder: facts.folder,
				};
				host.registerRoot(root);
				let folder: Promise<string | null> | undefined;
				leads.set(chatId, {
					root,
					settings: claimed.turn.settings,
					folder: () =>
						(folder ??= claimed
							.port("devicePlacement", {})
							.then(
								(placement) => (placement as { folder: string | null }).folder,
							)
							.catch(() => null)),
				});
			}
			trace("attach", { chat: chatId, helper: host.isHelper(chatId) });
			claimed.setLocalHelpers(host.portsFor(chatId));
			host.turnStarted(chatId);
		},
		detach(claimed) {
			const chatId = claimed.turn.session_id;
			trace("detach", {
				chat: chatId,
				stopped: claimed.wasStopped(),
				report: claimed.reportAtFinalize?.summary.length ?? null,
			});
			// A turn stopped from anywhere (the window, another device) stops its helpers.
			if (claimed.wasStopped()) host.stopTree(chatId);
			host.turnEnded(chatId, {
				stopped: claimed.wasStopped(),
				...(claimed.waitingFor ? { waitingFor: claimed.waitingFor } : {}),
				...(claimed.reportAtFinalize
					? {
							report: {
								summary: claimed.reportAtFinalize.summary,
								eventType: claimed.reportAtFinalize.eventType,
							},
						}
					: {}),
			});
		},
		stopTree: (chatId) => host.stopTree(chatId),
		stopHelper: (helperId) => host.stopHelper(helperId),
		markInterrupted: () => host.markInterrupted(),
		isHelper: (chatId) => host.isHelper(chatId),
	};
}

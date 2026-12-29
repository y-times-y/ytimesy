/**
 * `LocalTurnSession`: the claimed turn's session with the local store beside
 * it (docs/design/local-first-chats.md, phase 1). It has the same surface as
 * `TurnBoxTurnSession` and forwards every call to it exactly as before; it
 * ALSO writes the same items and messages into the local store.
 *
 * Order (spike section 6): the local commit comes first, then the call that
 * emits the window's relay event and posts to the server, so the window never
 * shows something the store does not hold.
 *
 * A local write that fails never fails the turn: a content-free warning is
 * logged, the chat's local copy is marked incomplete, and the next durable
 * write (a checkpoint or the finalize writes the whole turn again) backfills it
 * and clears the mark.
 */

import nodePath from "node:path";
import type { AgentTaskToolResponse } from "../../../../../src/domain/agent-task-tool.ts";
import {
	BACKGROUND_COMMAND_DEFAULT_MAX_SECONDS,
	isClaudeCommandId,
	withBackgroundCommandExits,
} from "../../../../../src/domain/background-command.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { settledTurnItems } from "../../../../../src/domain/turn-end.ts";
import {
	type CommandJournal,
	memoryCommandJournal,
} from "../../../../../src/server/adapters/agent-task-command-receipts.ts";
import type { LocalOnlyChatFacts } from "../../../../../src/server/jobs/local-only-ports.ts";
import type { LocalPlacement } from "../../../../../src/server/jobs/local-send.ts";
import {
	createPortCache,
	type LocalRoute,
} from "../../../../../src/server/jobs/local-send.ts";
import type { LocalTurnHooks } from "../../../../../src/server/jobs/local-turn-hooks.ts";
import type { LocalYSquaredSource } from "../../../../../src/server/jobs/local-y-squared.ts";
import {
	SEEDED_HISTORY_VERSION,
	type TurnBoxTurnSession,
} from "../../../../../src/server/jobs/turn-box-client.ts";
import { localAgentMessenger, localRouteOf } from "./agent-replies.ts";
import { rememberView } from "./chat-reads.ts";
import {
	type ComputerOffer,
	type LocalQueueSubmit,
	localY2Source,
} from "./local-y2-source.ts";
import { compareChat } from "./parity.ts";
import type { ChatStore } from "./store.ts";
import { localThreadPeers } from "./thread-peers.ts";
import { storeThreadSource } from "./y-squared-source.ts";

export type LocalHooksOptions = {
	readonly store: ChatStore;
	/** One id per launch of the app: turns left running by another launch are orphans. */
	readonly epoch: string;
	/**
	 * Development: after each checkpoint, read the server's copy back and
	 * compare (one more history read per step). Results are kept in the store.
	 */
	readonly verify?: boolean;
	/** Content-free warnings (operation and error class only). */
	readonly warn?: (line: string) => void;
	/** The account's user id: with it the hooks also carry what a local send needs (phase 2). */
	readonly userId?: string;
	/** Phase 3: sends are registered without their text; chats keep their content on this computer. */
	readonly contentFree?: boolean;
	/**
	 * Local-only chats (YTIMESY_LOCAL_ONLY): a send for a chat the server holds
	 * nothing of runs as a standalone turn, and the store is the chat's only record.
	 */
	readonly localOnly?: boolean;
	/**
	 * A local store call failed and the turn went on without it: the operation
	 * and the error's class name only (the app records it in its diagnostics log).
	 */
	readonly onWriteFailure?: (operation: string, errorClass: string) => void;
	/** What this computer can run now: the models its local Super agents choose from. */
	readonly computer?: ComputerOffer;
};

const OVERRIDDEN = new Set([
	"history",
	"checkpoint",
	"publishProgress",
	"finalize",
	"adapters",
]);

export function createLocalHooks(options: LocalHooksOptions): LocalTurnHooks {
	const { store, epoch } = options;
	const warn =
		options.warn ??
		((line: string) => console.warn(JSON.stringify({ ytimesy: line })));

	// Operations already reported outside a turn's own session.
	const reported = new Set<string>();
	/**
	 * A store call failed: one content-free warning per operation (class only),
	 * the chat's copy marked incomplete when it can be, and the diagnostics
	 * note. Never throws: the turn goes on, on the server's copy.
	 */
	const failed = (
		operation: string,
		error: unknown,
		chatId?: string,
		seen: Set<string> = reported,
	) => {
		if (!seen.has(operation)) {
			seen.add(operation);
			const errorClass = error instanceof Error ? error.name : "unknown";
			try {
				warn(`local-store-warning op=${operation} error=${errorClass}`);
			} catch {
				// A broken log is no reason to fail a turn.
			}
			try {
				options.onWriteFailure?.(operation, errorClass);
			} catch {
				// Diagnostics are best effort.
			}
		}
		if (!chatId) return;
		try {
			store.setIncomplete(chatId, `write failed: ${operation}`);
		} catch {
			// The store is gone; the turn goes on without it.
		}
	};
	/** A store call that never throws: the fallback is what a store without the answer means. */
	const safe = <T>(
		operation: string,
		chatId: string | undefined,
		run: () => T,
		fallback: T,
	): T => {
		try {
			return run();
		} catch (error) {
			failed(operation, error, chatId);
			return fallback;
		}
	};

	// What each chat's last turn ran on (this launch), and the reads that do not
	// change between its turns: a local send starts from them (local-send.ts).
	const routes = new Map<string, LocalRoute>();
	const portCache = createPortCache();

	// Each chat's branch (src/domain/chat-branch.ts): kept here for the turns of
	// this launch and in the chat's sealed meta. A chat's row appears with its
	// first checkpoint, so a name decided before that is written again then.
	const branches = new Map<string, { branch: string; note?: string }>();
	const chatBranch: NonNullable<LocalTurnHooks["chatBranch"]> = {
		recorded: (chatId) => {
			const held = branches.get(chatId)?.branch;
			if (held) return held;
			try {
				return store.chatInfo(chatId)?.meta?.recordedBranch ?? null;
			} catch {
				// The store is gone: the worktree itself is the record.
				return null;
			}
		},
		record: (chatId, branch, pendingNote) => {
			const note = pendingNote ?? branches.get(chatId)?.note;
			branches.set(chatId, { branch, ...(note ? { note } : {}) });
			try {
				store.setChatMeta(chatId, {
					recordedBranch: branch,
					...(pendingNote ? { branchNote: pendingNote } : {}),
				});
			} catch {
				// The store is behind; the name is still held for this launch.
			}
		},
		takeNote: (chatId) => {
			const held = branches.get(chatId);
			let note = held?.note ?? null;
			if (!note) {
				try {
					note = store.chatInfo(chatId)?.meta?.branchNote ?? null;
				} catch {
					note = null;
				}
			}
			if (!note) return null;
			if (held) branches.set(chatId, { branch: held.branch });
			try {
				store.setChatMeta(chatId, { branchNote: undefined });
			} catch {
				// Kept in memory only: it was cleared above.
			}
			return note;
		},
	};

	/** The app's queue, once the runner hands it over: a local Super agent's sends go through it. */
	let queueSubmit: LocalQueueSubmit | undefined;
	/** The person's own Stop on this computer, for its threads. */
	let stopTurn: LocalYSquaredSource["stop"];
	// A new local-only chat's placement (its project and folder), named by the
	// send before the chat's row exists; written with the turn's first receipt.
	const placements = new Map<string, LocalPlacement>();
	/** What a local-only turn knows about its chat: the send's placement, else the store's. */
	const localOnlyFacts = (
		chatId: string,
		placement?: LocalPlacement,
	): LocalOnlyChatFacts => {
		if (placement) placements.set(chatId, placement);
		const held = placements.get(chatId);
		let meta: ReturnType<ChatStore["chatInfo"]> = null;
		try {
			meta = store.chatInfo(chatId);
		} catch {
			// A store that cannot answer: what the send named is all there is.
		}
		// The computer Y² of a project of this computer: its tools read the project's threads here.
		let y2: ReturnType<typeof localY2Source> = null;
		let y2Folder: string | null = null;
		try {
			const project = store.localY2Project(chatId);
			if (project) {
				y2 = localY2Source(store, project.id, chatId, {
					...(options.computer ? { computer: options.computer } : {}),
					...(queueSubmit ? { submit: queueSubmit } : {}),
					...(stopTurn ? { stop: stopTurn } : {}),
					ownModel: (id) =>
						localRouteOf(routes.get(id) ?? store.chatInfo(id)?.meta?.route),
				});
				y2Folder = project.folder;
			}
		} catch {
			// A store that cannot answer: the chat is an ordinary one.
		}
		const sideOf = held?.sideOf ?? meta?.meta?.sideOf;
		return {
			folder: held?.folder ?? meta?.meta?.folder ?? y2Folder ?? null,
			projectId: held?.projectId ?? meta?.meta?.placedProject ?? null,
			title: meta?.title ?? null,
			...(y2 ? { y2 } : {}),
			...(sideOf
				? {
						side: {
							parentId: sideOf,
							parentTurnStatus:
								safe(
									"side-parent",
									undefined,
									() => store.chatInfo(sideOf)?.state,
									undefined,
								) === "running"
									? ("running" as const)
									: ("idle" as const),
						},
					}
				: {}),
		};
	};

	/** What ytimesy's own message runs a chat on: its agent's change of model, else its last turn's. */
	const nextRoute = (chatId: string) => {
		const meta = store.chatInfo(chatId)?.meta;
		return meta?.nextModel ?? localRouteOf(routes.get(chatId) ?? meta?.route);
	};

	/** Sends whose first rows are in the store already (send.store.receive). */
	const receipts = new WeakSet<TurnBoxTurnSession>();
	/** A turn's first rows: its message, the model's history and where the chat belongs. */
	const receiveTurn = (
		inner: TurnBoxTurnSession,
		history: {
			readonly items: readonly SessionItem[];
			readonly messages: readonly unknown[];
		},
	) => {
		const chatId = inner.turn.session_id;
		const placement = placements.get(chatId);
		store.receiveTurn({
			chatId,
			turnId: inner.turn.id,
			epoch,
			fromId: inner.itemsFrom ?? null,
			items: history.items,
			messages: history.messages,
			messagesFrom: inner.messagesFrom,
			modelId: inner.turn.model_id,
		});
		// What the chat runs on outlives this launch: a message another device
		// sends after a restart continues it (a send needs the same route).
		store.setChatMeta(chatId, {
			route: {
				modelId: inner.turn.model_id,
				revision: inner.turn.connection_revision,
			},
			...(branches.get(chatId)
				? { recordedBranch: branches.get(chatId)?.branch }
				: {}),
			// A turn that ran here alone: the store is the chat's only record,
			// and where it belongs is written with its row.
			...(inner.isStandalone
				? {
						localOnly: true,
						...(placement
							? {
									folder: placement.folder,
									// Not `projectId`: that is "the server lists this chat under it", and the
									// server lists no local-only chat (the sidebar then keeps it under its folder).
									placedProject: placement.projectId,
									...(placement.sideOf ? { sideOf: placement.sideOf } : {}),
								}
							: {}),
					}
				: {}),
		});
	};

	function session(inner: TurnBoxTurnSession): TurnBoxTurnSession {
		const chatId = inner.turn.session_id;
		const turnId = inner.turn.id;
		void safe(
			"next-model",
			chatId,
			() => {
				if (store.chatInfo(chatId)?.meta?.nextModel)
					store.setChatMeta(chatId, { nextModel: undefined });
			},
			undefined,
		);
		routes.set(chatId, {
			modelId: inner.turn.model_id,
			revision: inner.turn.connection_revision,
		});
		// A claimed turn only warms the cache; a send the window started reads it.
		inner.portCache ??= portCache(chatId, false);
		let received = receipts.has(inner);
		let lastVersion: string | null = received ? SEEDED_HISTORY_VERSION : null;
		let behind = false;
		const warned = new Set<string>();
		const fromId = (items: readonly SessionItem[]) =>
			inner.itemsFrom ?? items[0]?.id ?? null;

		/** Runs a local write; never throws. Returns whether it landed. */
		const local = (operation: string, run: () => void) => {
			try {
				run();
				return true;
			} catch (error) {
				failed(operation, error, chatId, warned);
				behind = true;
				return false;
			}
		};
		/** After a durable write landed: a copy that fell behind is whole again. */
		const caughtUp = () => {
			if (!behind) return;
			behind = false;
			local("clear-incomplete", () => store.setIncomplete(chatId, null));
		};

		const history = async () => {
			const result = await inner.history();
			if (result.version === lastVersion) return result;
			lastVersion = result.version;
			const wrote = local("receipt", () => {
				if (!received) receiveTurn(inner, result);
				else
					store.checkpoint({
						chatId,
						turnId,
						fromId: inner.itemsFrom ?? null,
						items: result.items,
						messages: result.messages,
						messagesFrom: inner.messagesFrom,
					});
			});
			if (wrote) {
				received = true;
				caughtUp();
			}
			return result;
		};

		const verify = async (from: string | null) => {
			if (!options.verify || from === null) return;
			try {
				const served = await inner.history();
				const report = compareChat(
					store,
					chatId,
					served.items.map((item) => ({ item })),
					{ fromId: from, allowServerAhead: false },
				);
				store.recordParity({
					chatId,
					ok: report.ok,
					serverItems: report.serverItems,
					localItems: report.localItems,
					mismatches:
						report.idMismatches +
						report.contentMismatches +
						report.missingLocal +
						report.extraLocal,
				});
			} catch {
				// A read that failed says nothing about parity.
			}
		};

		const checkpoint = async (
			messages: Parameters<TurnBoxTurnSession["checkpoint"]>[0],
			items: readonly SessionItem[],
			failover?: Parameters<TurnBoxTurnSession["checkpoint"]>[2],
		) => {
			if (
				local("checkpoint", () =>
					store.checkpoint({
						chatId,
						turnId,
						fromId: fromId(items),
						items,
						messages,
						messagesFrom: inner.messagesFrom,
					}),
				)
			)
				caughtUp();
			await inner.checkpoint(messages, items, failover);
			await verify(fromId(items));
		};

		const publishProgress = (items: readonly SessionItem[]) => {
			local("progress", () =>
				store.appendProgress(chatId, turnId, fromId(items), items),
			);
			inner.publishProgress(items);
		};

		const finalize = async (
			state: "completed" | "failed" | "cancelled",
			items: readonly SessionItem[],
			messages?: Parameters<TurnBoxTurnSession["finalize"]>[2],
		) => {
			// The computer settles the items (turn-end.ts: the end time on the user
			// message, "Saving changes" removed) and its stamp is canonical.
			const settled = settledTurnItems(items, Date.now());
			if (
				local("finalize", () =>
					store.finalizeTurn({
						chatId,
						turnId,
						state,
						fromId: fromId(settled),
						items: settled,
						...(messages ? { messages, messagesFrom: inner.messagesFrom } : {}),
					}),
				)
			)
				caughtUp();
			// The computer's settled copy (its own stamp) is what the server gets and
			// keeps: both hold the same completedAt (turn-end.ts is idempotent).
			// The computer's own count of its local-only turns: nothing is metered on
			// the server (local turns never were), so this is where one is kept.
			if (inner.isStandalone)
				local("turn-count", () =>
					store.setChatMeta(chatId, {
						turnCount: (store.chatInfo(chatId)?.meta?.turnCount ?? 0) + 1,
					}),
				);
			return inner.finalize(state, settled, messages);
		};

		const adapters = () => {
			const base = inner.adapters();
			return {
				...base,
				checkpointApiTurn: (
					_turn: unknown,
					messages: Parameters<typeof checkpoint>[0],
					items: readonly SessionItem[],
					failover?: Parameters<typeof checkpoint>[2],
				) => checkpoint(messages, items, failover),
				publishApiTurnProgress: async (
					_turn: unknown,
					items: readonly SessionItem[],
				) => {
					publishProgress(items);
					return 0;
				},
				finalizeApiTurn: (
					_turn: unknown,
					state: "completed" | "failed" | "cancelled",
					items: readonly SessionItem[],
					messages?: Parameters<typeof finalize>[2],
				) => finalize(state, items, messages),
			};
		};

		const overrides: Record<string, unknown> = {
			history,
			checkpoint,
			publishProgress,
			finalize,
			adapters,
		};
		return new Proxy(inner, {
			get(target, property) {
				if (typeof property === "string" && OVERRIDDEN.has(property))
					return overrides[property];
				const value = Reflect.get(target, property, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
			set(target, property, value) {
				Reflect.set(target, property, value, target);
				// The turn went on with another subscription's model (local-plan-switch.ts).
				if (
					property === "turn" &&
					routes.get(chatId)?.revision !== inner.turn.connection_revision
				) {
					const route = {
						modelId: inner.turn.model_id,
						revision: inner.turn.connection_revision,
					};
					routes.set(chatId, route);
					local("route", () => store.setChatMeta(chatId, { route }));
				}
				return true;
			},
		});
	}

	function journal(inner: TurnBoxTurnSession): CommandJournal {
		void inner;
		// A store that fails falls back to memory for the rest of the turn: a
		// tool call is never blocked by the local copy.
		const memory = memoryCommandJournal();
		let broken = false;
		const guard = <T>(use: () => T, fallback: () => T): T => {
			if (!broken) {
				try {
					return use();
				} catch (error) {
					broken = true;
					failed("journal", error);
				}
			}
			return fallback();
		};
		return {
			claim: async (sessionId, requestId) =>
				guard(
					() => store.claimCall(sessionId, requestId, epoch),
					() => memory.claim(sessionId, requestId) as never,
				),
			complete: async (sessionId, response: AgentTaskToolResponse) =>
				guard(
					() => store.completeCall(sessionId, response),
					() => memory.complete(sessionId, response) as never,
				),
			renew: async (sessionId, requestId) => {
				const processing = guard(
					() => store.callIsProcessing(sessionId, requestId, epoch),
					() => true,
				);
				if (!processing)
					throw new Error("The command journal claim is no longer processing.");
			},
		};
	}

	const send: LocalTurnHooks["send"] = options.userId
		? {
				userId: options.userId,
				lastRoute: (chatId) =>
					routes.get(chatId) ??
					safe(
						"route",
						chatId,
						() => store.chatInfo(chatId)?.meta?.route,
						undefined,
					),
				portCache,
				...(options.contentFree
					? {
							contentFree: {
								folderId: (folder: string) =>
									store.folderId(nodePath.resolve(folder)),
							},
						}
					: {}),
				// Always there: a chat only this computer holds (an imported session, a
				// chat a standalone turn ran) has no server to go on with, whatever the
				// mode says. The mode decides which other sends use it.
				localOnly: {
					facts: localOnlyFacts,
					mode: Boolean(options.localOnly),
					// A local Super agent's starts, messages and retries go through the queue.
					ySquaredSender: (submit, stop) => {
						queueSubmit = submit;
						stopTurn = stop;
					},
					// A thread's reads of its project's other threads, and its messages to them.
					threadPeers: (submit, paid) =>
						localThreadPeers(store, {
							submit,
							route: nextRoute,
							...(paid ? { paid } : {}),
						}),
					// A Super agent's request to another of its project's Super agents.
					agentMessenger: (submit) =>
						localAgentMessenger(store, {
							submit,
							ownModel: (chatId) =>
								localRouteOf(
									routes.get(chatId) ?? store.chatInfo(chatId)?.meta?.route,
								),
						}),
				},
				outgoing: store,
				wakes: {
					all: () => safe("wakes", undefined, () => store.wakes(), []),
					// Not `safe`: a wake that was not written down must not be promised or sent.
					save: (wake) => store.wakeSave(wake),
					remove: (id) =>
						safe(
							"wake-remove",
							undefined,
							() => store.wakeRemove(id),
							undefined,
						),
					route: (chatId) =>
						safe("wake-route", undefined, () => nextRoute(chatId), null),
					live: (chatId) =>
						safe(
							"wake-chat",
							undefined,
							() => {
								const meta = store.chatInfo(chatId)?.meta;
								return !meta?.hiddenAt && !meta?.movedToCloud;
							},
							true,
						),
					recentChats: () =>
						safe(
							"wake-chats",
							undefined,
							() =>
								store
									.chatInfos()
									.filter((chat) => !chat.meta?.hiddenAt && !chat.meta?.sideOf)
									.slice(0, 30)
									.map((chat) => chat.id),
							[],
						),
				},
				noteModel: (chatId, modelId) =>
					void safe(
						"note-model",
						chatId,
						() => {
							store.setChatMeta(chatId, { nextModel: modelId });
							return rememberView(store, {
								chatId,
								fields: { listedModelId: modelId, listedModelAt: Date.now() },
							});
						},
						false,
					),
				openBackground: (chatId, also = []) =>
					safe(
						"open-background",
						chatId,
						() => {
							const info = store.chatInfo(chatId);
							const folder = info?.meta?.folder;
							const modelId = nextRoute(chatId);
							if (!folder || !modelId) return null;
							const ids = new Set<string>(also);
							for (const { id, startedAt } of store.openCommands(chatId)
								.running) {
								// Claude Code's own are only what the runner says is open; one past the safety cap has ended.
								if (
									!isClaudeCommandId(id) &&
									Date.now() - startedAt <=
										BACKGROUND_COMMAND_DEFAULT_MAX_SECONDS * 1000
								)
									ids.add(id);
							}
							return ids.size
								? { ids: [...ids].slice(-20), folder, modelId }
								: null;
						},
						null,
					),
				closeBackground: (chatId, exits) =>
					safe(
						"close-background",
						chatId,
						() => {
							const { itemIds } = store.openCommands(chatId);
							for (const { id } of exits) {
								const itemId = itemIds.get(id);
								const item = itemId && store.itemDetail(chatId, itemId);
								if (!item) continue;
								const [closed] = withBackgroundCommandExits(
									[item],
									exits.map((exit) => ({ ...exit, announced: false })),
								);
								if (closed) store.replaceItem(chatId, closed);
							}
						},
						undefined,
					),
				chatState: (chatId) =>
					safe(
						"send-state",
						chatId,
						() => store.sendState(chatId)?.state ?? null,
						null,
					),
				// A store that cannot answer means "no local copy": the send goes the server's way.
				store: {
					chat: (chatId) =>
						safe("send-chat", chatId, () => store.sendState(chatId), null),
					messages: (chatId) =>
						safe(
							"send-messages",
							chatId,
							() => {
								const saved = store.messages(chatId);
								// Whole from the first message, or the server's own build differs.
								return saved.every((entry, index) => entry.position === index)
									? saved.map((entry) => entry.message)
									: null;
							},
							null,
						),
					localOnly: (chatId) =>
						safe(
							"send-local-only",
							chatId,
							() => Boolean(store.chatInfo(chatId)?.meta?.localOnly),
							false,
						),
					sideOf: (chatId) =>
						safe(
							"send-side-of",
							chatId,
							() => store.chatInfo(chatId)?.meta?.sideOf ?? null,
							null,
						),
					items: (chatId) =>
						safe(
							"send-items",
							undefined,
							() => store.items(chatId).map((entry) => entry.item),
							[],
						),
					imported: (chatId) =>
						safe(
							"send-imported",
							chatId,
							() => Boolean(store.chatInfo(chatId)?.meta?.importedFrom),
							false,
						),
					lastTurn: (chatId) =>
						safe(
							"send-last-turn",
							chatId,
							() => {
								const state = store.lastTurnState(chatId);
								return state ? { state } : null;
							},
							null,
						),
					// Not `safe`: a write that failed is tried again, and reported, by the turn itself.
					receive: (session, history) => {
						try {
							receiveTurn(session, history);
							receipts.add(session);
						} catch {
							// The turn's own first write.
						}
					},
					movedToCloud: (chatId) =>
						safe(
							"send-moved",
							undefined,
							() => Boolean(store.chatInfo(chatId)?.meta?.movedToCloud),
							false,
						),
					discardTurn: (chatId, turnId) =>
						safe(
							"send-discard",
							chatId,
							() => store.discardTurn(chatId, turnId),
							undefined,
						),
				},
			}
		: undefined;
	// Chats whose moving turn is not wholly in the cloud: found once per launch, then kept.
	let waiting: Set<string> | null = null;
	const unsent = () => {
		waiting ??= safe(
			"moved-rest-find",
			undefined,
			() =>
				new Set(
					store
						.chatInfos()
						.filter((info) => info.meta?.movedRest)
						.map((info) => info.id),
				),
			null,
		);
		return waiting;
	};
	// move_to_cloud reads a chat's history from here, for this chat only.
	const history = {
		items: (chatId: string) =>
			store.items(chatId).map(({ position, item }) => ({ position, item })),
		// After the move this copy is a snapshot: reads go to the server.
		markMoved: (chatId: string, rest?: { readonly after: string | null }) => {
			safe(
				"mark-moved",
				undefined,
				() =>
					store.setChatMeta(chatId, {
						movedToCloud: true,
						...(rest ? { movedRest: rest } : {}),
					}),
				undefined,
			);
			if (rest) unsent()?.add(chatId);
		},
		unsentRest: () =>
			safe(
				"moved-rest",
				undefined,
				() =>
					[...(unsent() ?? [])].flatMap((chatId) => {
						const info = store.chatInfo(chatId);
						const rest = info?.meta?.movedRest;
						// Still running here: it is sent once it has ended.
						if (!rest || info?.state === "running") return [];
						const all = store.items(chatId).map(({ item }) => item);
						const from =
							rest.after === null
								? 0
								: all.findIndex(
										(item) => (item as { id?: string }).id === rest.after,
									) + 1;
						const items = all.slice(from);
						return (from > 0 || rest.after === null) && items.length
							? [{ chatId, after: rest.after, items }]
							: [];
					}),
				[],
			),
		restSent: (chatId: string) => {
			safe(
				"moved-rest-sent",
				undefined,
				() => store.setChatMeta(chatId, { movedRest: undefined }),
				undefined,
			);
			unsent()?.delete(chatId);
		},
	};
	return {
		session,
		journal,
		history,
		// A store that cannot answer: not an imported chat (no carried work), the turn goes on.
		importedChat: (chatId: string) =>
			safe(
				"imported",
				chatId,
				() => Boolean(store.chatInfo(chatId)?.meta?.importedFrom),
				false,
			),
		chatBranch,
		...(options.contentFree ? { threads: storeThreadSource(store) } : {}),
		...(send ? { send } : {}),
		// Helpers of chats whose content stays on this computer live in this store.
		...(send
			? {
					helperStore: {
						storage: {
							put: (record) => store.putHelper(record),
							get: (id) =>
								safe("helper-get", undefined, () => store.getHelper(id), null),
							family: (rootId) =>
								safe(
									"helper-family",
									undefined,
									() => store.helpersOfRoot(rootId),
									[],
								),
							running: () =>
								safe(
									"helper-running",
									undefined,
									() => store.runningHelpers(),
									[],
								),
							all: () =>
								safe("helper-all", undefined, () => store.allHelpers(), []),
						},
						items: (chatId) =>
							safe(
								"helper-items",
								undefined,
								() => store.items(chatId).map((entry) => entry.item),
								[],
							),
						messages: (chatId) =>
							safe(
								"helper-messages",
								undefined,
								() =>
									store.messages(chatId).map((entry) => entry.message as never),
								[],
							),
						facts: localOnlyFacts,
					},
				}
			: {}),
	};
}

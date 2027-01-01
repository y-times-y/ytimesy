import * as Crypto from "expo-crypto";
import { createStore, type StoreApi, useStore } from "zustand";
import type { ListedModel } from "#/domain/listed-model";
import {
	DEFAULT_MACHINE_SIZE,
	type MachineSizeId,
} from "#/domain/machine-size";
import { ownModelToFollow } from "#/domain/own-model";
import type { SendBlocker } from "#/domain/send-blocked";
import type { SessionItem, SessionTurnStatus } from "#/domain/session-item";
import { type TurnPhase, turnPhaseOf } from "#/domain/turn-phase";
import { ApiError, call, errorMessage } from "@/lib/api";
import { askComputer, type ComputerPlace, modelsOf } from "@/lib/computer";
import { haptic } from "@/lib/haptics";
import { followChat, type LiveProgress } from "@/lib/live";
import {
	computerSections,
	harnessOf,
	type ModelSection,
	modelSections,
	offersFast,
	tidied,
} from "@/lib/models";
import { readStored, removeStored, writeStored } from "@/lib/storage";
import { reuseRows, type TimelineRow, timelineRows } from "@/lib/timeline";
import { mayReachAi } from "./ai-permission";
import { noteChat, readComputers, refresh, useApp } from "./app";
import { offerNotifications } from "./notifications";

export type PickedImage = {
	readonly id: string;
	readonly name: string;
	readonly uri: string;
	readonly mediaType: string;
	readonly base64: string;
};

/** The server's view of a chat (`PublicCodexSession`), as far as the phone reads it. */
type ServerView = {
	readonly agentSessionId?: string | null;
	readonly selectedBranch?: string | null;
	readonly models?: readonly ListedModel[];
	readonly listedModelId?: string;
	readonly canSend?: boolean;
	readonly sendBlockers?: readonly SendBlocker[];
	readonly turnStatus?: SessionTurnStatus;
	readonly turnPhase?: TurnPhase;
	readonly items?: readonly SessionItem[];
	readonly hasOlderItems?: boolean;
	/** A message the server refused comes back as an empty view that says why. */
	readonly connection?: { readonly status: string; readonly message?: string };
	/** "device": the messages are on the person's computer, not in this view. */
	readonly contentHome?: string;
};

export type ChatState = {
	readonly projectId: string;
	readonly sessionId: string | null;
	readonly items: readonly SessionItem[];
	readonly rows: readonly TimelineRow[];
	readonly turnStatus: SessionTurnStatus;
	readonly phase?: TurnPhase;
	readonly hasOlderItems: boolean;
	readonly branch: string | null;
	readonly models: readonly ListedModel[];
	readonly sections: readonly ModelSection[];
	/** Before the first answer nothing is known, which is not "no model". */
	readonly modelsRead: boolean;
	readonly listedModelId: string;
	readonly canSend: boolean;
	readonly blockers: readonly SendBlocker[];
	readonly loading: boolean;
	readonly loadingOlder: boolean;
	readonly sending: boolean;
	readonly stopping: boolean;
	readonly connected: boolean;
	/** The last read's; the next one that works clears it. */
	readonly error: string | null;
	/** Why the last thing the person did failed; stays until they do another. */
	readonly refused: string | null;
	/** Its messages are kept on the person's computer. */
	readonly onComputer: boolean;
	readonly draft: string;
	readonly images: readonly PickedImage[];
	readonly modelId: string | null;
	readonly levelId: string | null;
	readonly fast: boolean;
	/** The machine size picked for a new thread; its first message carries it. */
	readonly machineSize: MachineSizeId | null;
	/** The size a thread's machine is being given. */
	readonly growingTo: MachineSizeId | null;
};

type SavedChat = Pick<
	ChatState,
	"items" | "hasOlderItems" | "models" | "listedModelId" | "branch"
>;

type Offered = Pick<ChatState, "models" | "sections" | "listedModelId">;
const NEW_KEY = "new-thread";
/** What was last picked, for the next new thread to start with. */
type Picked = Pick<ChatState, "modelId" | "levelId" | "fast">;
/** The server's words for a thread that was deleted. */
const GONE = "Session is not in this project.";
/** A turn that has not stopped by then may be asked again. */
const STOP_WAIT_MS = 20_000;

/** The end of a chat kept on the phone, so opening it again is instant. */
const SAVED_ITEMS = 60;
const SAVED_BYTES = 400_000;

/**
 * The transcript after a newer copy of its end: turns the reader scrolled up
 * to stay in place above it. Null when the copy does not join what is shown.
 */
export function joinOlder(
	shown: readonly SessionItem[],
	latest: readonly SessionItem[],
): readonly SessionItem[] | null {
	const first = latest[0]?.id;
	const joint = first ? shown.findIndex(({ id }) => id === first) : -1;
	return joint > 0 ? [...shown.slice(0, joint), ...latest] : null;
}

const isSending = (item: SessionItem) =>
	item.kind === "userMessage" && item.sending === true;

export type ChatHandle = ReturnType<typeof createChat>;

function createChat(projectId: string, openedId: string | null) {
	const savedKey = (id: string) => `chat:${id}`;
	const draftKey = (id: string | null) => `draft:${id ?? `new-${projectId}`}`;
	const saved = openedId ? readStored<SavedChat>(savedKey(openedId)) : null;
	const items = saved?.items ?? [];
	/** The computer that holds it; the last one known, should its list be gone. */
	let held: ComputerPlace | undefined;
	const place = () => {
		held =
			useApp.getState().projects.find(({ id }) => id === projectId)?.computer ??
			held;
		return held;
	};
	/** The server, or the computer the thread is on, by the same names. */
	const ask = <T>(
		name: Parameters<typeof call>[0],
		data: Record<string, unknown>,
	): Promise<T> => {
		const computer = place();
		return computer
			? (askComputer(computer, name, data) as Promise<T>)
			: call<T>(name, data);
	};
	/** A computer's models are its own: a pick there is no pick for the cloud. */
	const own = (key: string) => {
		const id = place()?.device.id;
		return id ? `${key}:${id}` : key;
	};
	const newThreadKey = own(NEW_KEY);
	const pickedKey = own("picked-model");
	/** What a new thread offered last time, so the first frame has its model. */
	const offered = openedId ? null : readStored<Offered>(newThreadKey);
	const picked = openedId ? null : readStored<Picked>(pickedKey);

	const store: StoreApi<ChatState> = createStore<ChatState>(() => ({
		projectId,
		sessionId: openedId,
		items,
		rows: timelineRows(items),
		turnStatus: "idle",
		hasOlderItems: saved?.hasOlderItems ?? false,
		branch: saved?.branch ?? null,
		models: saved?.models ?? offered?.models ?? [],
		sections: offered?.sections ?? [],
		modelsRead: saved !== null || offered !== null,
		listedModelId: saved?.listedModelId ?? offered?.listedModelId ?? "",
		canSend: true,
		blockers: [],
		loading: openedId !== null && saved === null,
		loadingOlder: false,
		sending: false,
		stopping: false,
		connected: true,
		error: null,
		refused: null,
		onComputer: false,
		draft: readStored<string>(draftKey(openedId)) ?? "",
		images: [],
		modelId: picked?.modelId ?? null,
		levelId: picked?.levelId ?? null,
		fast: picked?.fast ?? false,
		machineSize: null,
		growingTo: null,
	}));
	const { getState: get, setState: set } = store;

	/** Shown at once, until a copy from the server holds it. */
	let pending: SessionItem | null = null;
	/**
	 * A message whose answer was lost: the server may hold it. Sent again as it
	 * was it keeps its id, by which the server knows it and runs it once.
	 */
	let lost: { id: string; key: string; text: string } | null = null;
	let stopWait: ReturnType<typeof setTimeout> | undefined;
	let unfollow: (() => void) | null = null;
	let polling: ReturnType<typeof setTimeout> | null = null;
	let viewers = 0;
	/** The agent's last change of its own model shown here: taken once, so a later pick stays. */
	let followedChange = 0;
	let modelsRead: Promise<void> = Promise.resolve();

	const listed = () =>
		useApp.getState().chats.find(({ id }) => id === get().sessionId);

	const scope = () => ({
		projectId,
		...(get().sessionId ? { sessionId: get().sessionId } : {}),
		...(listed()?.harnessId ? { harnessId: listed()?.harnessId } : {}),
	});

	function showItems(latest: readonly SessionItem[], hasOlderItems: boolean) {
		const shown = get().items.filter(({ id }) => id !== pending?.id);
		if (pending && latest.some(({ id }) => id === pending?.id)) pending = null;
		if (lost && latest.some(({ id }) => id === lost?.id)) {
			// It did arrive: not to be sent a second time.
			if (get().draft.trim() === lost.text) {
				handle.setDraft("");
				set({ images: [], refused: null });
			}
			lost = null;
		}
		const joined = joinOlder(shown, latest);
		const next = [...(joined ?? latest), ...(pending ? [pending] : [])];
		set((state) => ({
			items: next,
			rows: reuseRows(state.rows, timelineRows(next)),
			hasOlderItems: joined ? state.hasOlderItems : hasOlderItems,
		}));
		const change = ownModelToFollow(next, undefined);
		if (change && change.at > followedChange) {
			followedChange = change.at;
			set({ modelId: change.modelId, levelId: change.reasoning ?? null });
		}
	}

	function markReleased(messageId: string, released: true | undefined) {
		set((state) => {
			const items = state.items.map((item) =>
				item.kind === "userMessage" && item.id === messageId && item.queued
					? { ...item, released }
					: item,
			);
			return { items, rows: reuseRows(state.rows, timelineRows(items)) };
		});
	}

	function save() {
		const { sessionId, items, hasOlderItems, models, listedModelId, branch } =
			get();
		if (!sessionId || !items.length) return;
		const kept: SavedChat = {
			items: items.slice(-SAVED_ITEMS),
			hasOlderItems: hasOlderItems || items.length > SAVED_ITEMS,
			models,
			listedModelId,
			branch,
		};
		if (JSON.stringify(kept).length <= SAVED_BYTES)
			writeStored(savedKey(sessionId), kept);
	}

	/** A stop only asks: the turn is over once a view or a frame says so. */
	function stopped() {
		clearTimeout(stopWait);
		if (get().stopping) set({ stopping: false });
	}

	function takeView(view: ServerView) {
		const turnStatus = view.turnStatus ?? "idle";
		if (turnStatus !== "running") stopped();
		set((state) => ({
			turnStatus,
			phase: view.turnPhase,
			branch: view.selectedBranch ?? state.branch,
			models: view.models?.length ? view.models.map(tidied) : state.models,
			listedModelId: view.listedModelId || state.listedModelId,
			canSend: view.canSend ?? true,
			blockers: view.sendBlockers ?? [],
			loading: false,
			error: null,
			onComputer: view.contentHome === "device",
			...(held ? { connected: true } : {}),
		}));
		showItems(
			view.items ?? get().items,
			view.hasOlderItems ?? get().hasOlderItems,
		);
		const { sessionId } = get();
		if (sessionId) noteChat(sessionId, { turnStatus });
		save();
	}

	async function read() {
		try {
			const answer = await ask<{ mode: string; view?: ServerView }>(
				"readChat",
				scope(),
			);
			if (answer.mode !== "full" || !answer.view) return;
			const { sessionId } = get();
			// A sign-in or database that failed for a moment answers as if nothing were there.
			if (sessionId && answer.view.agentSessionId !== sessionId)
				throw new Error("This thread could not be read. Try again.");
			if (sessionId) takeView(answer.view);
			else {
				// Not made yet: only what a first message needs to know.
				const { models, listedModelId, canSend, sendBlockers } = answer.view;
				set({
					models: (models ?? []).map(tidied),
					listedModelId: listedModelId ?? "",
					canSend: canSend ?? true,
					blockers: sendBlockers ?? [],
				});
				saveOffered();
			}
		} catch (error) {
			if (errorMessage(error) === GONE) return gone();
			// Before a first message only a model matters, from whichever source.
			if (!get().sessionId) await modelsRead;
			const { items, sessionId, sections } = get();
			const usable = items.length > 0 || (!sessionId && sections.length > 0);
			set({
				loading: false,
				...(held && sessionId ? { connected: false } : {}),
				...(usable ? {} : { error: errorMessage(error) }),
			});
		}
	}

	function gone() {
		rest();
		stopped();
		set({
			loading: false,
			connected: true,
			turnStatus: "idle",
			error: "This thread is no longer available.",
		});
	}

	async function readModels() {
		const computer = place();
		if (computer) {
			const models = modelsOf(computer).map(tidied);
			set({
				sections: computerSections(models, computer.device.name),
				modelsRead: true,
			});
			return;
		}
		const [chatgpt, api] = await Promise.all(
			["codex", "api"].map((provider) =>
				call<ListedModel[]>("modelCatalog", { provider }).catch(() => []),
			),
		);
		const sections = modelSections(chatgpt ?? [], api ?? []);
		set({ sections, modelsRead: true });
		if (!get().sessionId) saveOffered();
	}

	function saveOffered() {
		const { models, sections, listedModelId } = get();
		if (sections.length)
			writeStored(newThreadKey, {
				models,
				sections,
				listedModelId,
			} satisfies Offered);
	}

	function takeProgress(progress: LiveProgress) {
		const before = get().turnStatus;
		const { turnStatus } = progress;
		const phase = turnPhaseOf(progress);
		if (turnStatus !== "running") stopped();
		set({ turnStatus, phase, loading: false, connected: true, error: null });
		showItems(progress.items, progress.hasOlderItems);
		noteChat(progress.sessionId, { turnStatus });
		if (before === "running" && turnStatus !== "running") {
			haptic(turnStatus === "failed" ? "failure" : "success");
			save();
			// The turn's end can change what may be sent next.
			void read();
			void refresh();
		}
	}

	function poll() {
		if (polling) return;
		const next = async () => {
			await read();
			if (!polling) return;
			const running = get().turnStatus === "running";
			polling = setTimeout(next, running ? 1_500 : 10_000);
		};
		polling = setTimeout(next, 0);
	}

	function stopPolling() {
		if (polling) clearTimeout(polling);
		polling = null;
	}

	function follow() {
		const { sessionId } = get();
		if (unfollow || !sessionId || viewers === 0) return;
		// No socket reaches a computer: it is asked, often while it works.
		if (place()) return poll();
		unfollow = followChat(
			{ projectId, sessionId },
			{
				progress: takeProgress,
				notOffered: poll,
				gone,
				connection: (connected) => {
					set({ connected });
					// Some networks block sockets but not requests.
					if (connected) stopPolling();
					else poll();
				},
			},
		);
	}

	function rest() {
		unfollow?.();
		unfollow = null;
		stopPolling();
		save();
	}

	const selectedModel = (): ListedModel | undefined => {
		const { modelId, listedModelId, sections, models } = get();
		const known = [...sections.flatMap((section) => section.models), ...models];
		const id = modelId ?? listedModelId;
		const found = known.find((model) => model.id === id);
		if (found || !id || !get().sessionId) return found ?? known[0];
		// The thread's own, though no longer offered or on a computer: it is
		// never swapped for another behind the person's back.
		return { id, label: id.slice(id.lastIndexOf("/") + 1) };
	};

	async function send(
		text: string,
		options: {
			readonly images?: readonly PickedImage[];
			readonly continueOn?: string;
			readonly approvesPlan?: boolean;
		} = {},
	): Promise<boolean> {
		if (!(await mayReachAi())) return false;
		const model = selectedModel();
		if (!model || get().sending) return false;
		const { sessionId, levelId, fast } = get();
		const images = options.images ?? [];
		const key = JSON.stringify([text, images.map(({ id }) => id)]);
		const messageId = lost?.key === key ? lost.id : Crypto.randomUUID();
		const level = model.reasoning?.levels.some(({ id }) => id === levelId)
			? levelId
			: model.reasoning?.defaultLevelId;
		pending = {
			kind: "userMessage",
			id: messageId as SessionItem["id"],
			text,
			sending: true,
			sentBy: "person",
			// Where it will wait, so it does not land in the thread and jump.
			...(get().turnStatus === "running" ? { queued: true } : {}),
		};
		set({ sending: true, error: null, refused: null });
		showItems(get().items, get().hasOlderItems);
		haptic("send");
		try {
			const view = await ask<ServerView>("send", {
				...scope(),
				harnessId: harnessOf(model.id),
				text,
				modelId: model.id,
				userMessageId: messageId,
				...(sessionId ? {} : { createNew: true }),
				...(!sessionId && !place() && get().machineSize
					? { machineSize: get().machineSize }
					: {}),
				...(level ? { variant: level } : {}),
				...(fast && offersFast(model) ? { fast: true, speed: "fast" } : {}),
				...(options.continueOn ? { continueOn: options.continueOn } : {}),
				...(options.approvesPlan ? { approvesPlan: true } : {}),
				...(images.length
					? {
							attachments: images.map(({ name, mediaType, base64 }) => ({
								name,
								mediaType,
								base64,
							})),
						}
					: {}),
			});
			if (view.connection?.status === "failed")
				throw new Error(
					view.connection.message ?? "The message was not sent. Try again.",
				);
			lost = null;
			offerNotifications();
			if (!sessionId && view.agentSessionId) {
				set({ sessionId: view.agentSessionId });
				open.set(view.agentSessionId, handle);
				open.delete(newKey(projectId));
			}
			takeView(view);
			follow();
			void refresh();
			if (held) void readComputers(true);
			return true;
		} catch (error) {
			const failed = pending?.id;
			pending = null;
			// Already here by a frame: only its answer was lost.
			if (get().items.some((i) => i.id === messageId && !isSending(i)))
				return true;
			lost =
				error instanceof ApiError && error.kind === "offline"
					? { id: messageId, key, text }
					: null;
			const kept = get().items.filter(({ id }) => id !== failed);
			set({
				items: kept,
				rows: timelineRows(kept),
				refused: errorMessage(error),
			});
			haptic("failure");
			return false;
		} finally {
			set({ sending: false });
		}
	}

	function pick(change: Partial<Picked>) {
		set(change);
		writeStored(pickedKey, {
			modelId: selectedModel()?.id ?? null,
			levelId: get().levelId,
			fast: get().fast,
		} satisfies Picked);
	}

	const handle = {
		store,
		selectedModel,
		send,
		/** The computer the thread is on, if it is on one. */
		place,
		/** A step whole, when the transcript holds only its ends. */
		detail: (sessionId: string, itemId: string) =>
			ask<string | null>("itemDetail", { sessionId, itemId }),
		/** The screen is showing the chat; the answer stops that. */
		view() {
			viewers += 1;
			modelsRead = readModels();
			void read();
			follow();
			return () => {
				viewers -= 1;
				if (viewers === 0) rest();
			};
		},
		/** The app came back to the front: the socket may be long dead. */
		wake() {
			if (viewers === 0) return;
			rest();
			follow();
		},
		sleep: rest,
		/** GitHub or a plan was connected: what may be sent has changed. */
		recheck() {
			if (viewers === 0) return;
			modelsRead = readModels();
			void read();
		},
		setDraft(draft: string) {
			set({ draft });
			const key = draftKey(get().sessionId);
			if (draft) writeStored(key, draft);
			else removeStored(key);
		},
		addImages(images: readonly PickedImage[]) {
			set((state) => ({ images: [...state.images, ...images] }));
		},
		removeImage(id: string) {
			set((state) => ({ images: state.images.filter((i) => i.id !== id) }));
		},
		async sendDraft() {
			// Asked with the draft still in place.
			if (!(await mayReachAi())) return;
			const { draft, images, sessionId } = get();
			const text = draft.trim();
			if (!text && !images.length) return;
			removeStored(draftKey(sessionId));
			set({ draft: "", images: [] });
			if (await send(text, { images })) return;
			// Not sent: back in the composer, unless something new was typed.
			if (!get().draft) handle.setDraft(draft);
			set((state) => ({ images: [...images, ...state.images] }));
		},
		async stop() {
			if (!get().sessionId || get().stopping) return;
			set({ stopping: true, refused: null });
			clearTimeout(stopWait);
			stopWait = setTimeout(stopped, STOP_WAIT_MS);
			haptic("tap");
			try {
				const view = await ask<ServerView>("stop", scope());
				if (view.connection?.status === "failed")
					throw new Error(
						view.connection.message ?? "It could not be stopped.",
					);
				if (view.agentSessionId === get().sessionId) takeView(view);
			} catch (error) {
				stopped();
				set({ refused: errorMessage(error) });
			}
		},
		async removeQueued(messageId: string) {
			set({ refused: null });
			const removed = await ask("removeQueued", {
				...scope(),
				messageId,
			}).then(
				() => true,
				(error: unknown) => {
					set({ refused: errorMessage(error) });
					return false;
				},
			);
			await read();
			return removed;
		},
		/** Back into the composer, before anything already typed there. */
		async editQueued(messageId: string, text: string) {
			if (!(await handle.removeQueued(messageId))) return;
			// A step took it first: the server calls that success, and it is sent.
			if (get().items.some(({ id }) => id === messageId)) return;
			const { draft } = get();
			handle.setDraft(draft ? `${text}\n${draft}` : text);
		},
		async sendQueuedNow(messageId: string) {
			set({ refused: null });
			// Said at once; the agent reads it after the step it is on.
			markReleased(messageId, true);
			await ask("releaseQueued", { ...scope(), messageId }).catch(
				(error: unknown) => {
					markReleased(messageId, undefined);
					set({ refused: errorMessage(error) });
				},
			);
			await read();
		},
		async loadOlder() {
			const { hasOlderItems, loadingOlder, sessionId, items } = get();
			const before = items[0]?.id;
			if (!hasOlderItems || loadingOlder || !sessionId || !before) return;
			set({ loadingOlder: true });
			try {
				const page = await ask<{
					items: SessionItem[];
					hasOlderItems: boolean;
					found: boolean;
				}>("olderItems", { projectId, sessionId, before });
				if (!page.found) return void (await read());
				set((state) => {
					const items = [...page.items, ...state.items];
					return {
						items,
						rows: reuseRows(state.rows, timelineRows(items)),
						hasOlderItems: page.hasOlderItems,
					};
				});
			} catch (error) {
				set({ error: errorMessage(error) });
			} finally {
				set({ loadingOlder: false });
			}
		},
		/** A new thread's machine is made at the size; one at work has its own grown. */
		async pickMachine(size: MachineSizeId) {
			const { sessionId } = get();
			if (!sessionId) return set({ machineSize: size });
			set({ growingTo: size, refused: null });
			try {
				const { problem } = await call<{ problem: string | null }>(
					"resizeMachine",
					{ projectId, sessionId, size },
				);
				if (problem) throw new Error(problem);
				set({ machineSize: size });
				noteChat(sessionId, { machineSize: size });
				haptic("success");
			} catch (error) {
				set({ refused: errorMessage(error) });
				haptic("failure");
			} finally {
				set({ growingTo: null });
			}
		},
		pickModel: (modelId: string) => pick({ modelId, levelId: null }),
		pickLevel: (levelId: string) => pick({ levelId }),
		setFast: (fast: boolean) => pick({ fast }),
		dismissError: () => set({ error: null, refused: null }),
	};
	return handle;
}

/**
 * The size of a thread's machine in the cloud: what the list says it was given,
 * else what was picked here, else the project's. Null where it has none of its
 * own: on a computer, or a Super agent.
 */
export function useMachineSize(chat: ChatHandle): MachineSizeId | null {
	const { projectId, sessionId, machineSize, growingTo } = useStore(chat.store);
	const listed = useApp((state) =>
		state.chats.find(({ id }) => id === sessionId),
	);
	const project = useApp((state) =>
		state.projects.find(({ id }) => id === projectId),
	);
	if (chat.place() || listed?.deviceId || listed?.executionPlace === "device")
		return null;
	if (listed?.role === "y2") return null;
	return (
		growingTo ??
		listed?.machineSize ??
		machineSize ??
		project?.machineSize ??
		DEFAULT_MACHINE_SIZE
	);
}

const open = new Map<string, ChatHandle>();
const newKey = (projectId: string) => `new-${projectId}`;

/** The one store of a chat, shared by its screen and its sheets. */
export function chatFor(projectId: string, sessionId: string | null) {
	const key = sessionId ?? newKey(projectId);
	let chat = open.get(key);
	if (!chat) {
		chat = createChat(projectId, sessionId);
		open.set(key, chat);
	}
	return chat;
}

/** After connecting GitHub or a plan: chats on screen ask again what they may send. */
export function recheckChats() {
	for (const chat of open.values()) chat.recheck();
}

/** Signing out forgets every open chat. */
useApp.subscribe((state, before) => {
	if (before.signedIn && !state.signedIn) {
		for (const chat of open.values()) chat.sleep();
		open.clear();
	}
});

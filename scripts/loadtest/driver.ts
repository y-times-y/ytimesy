// The synthetic workload: N users x C concurrent turns each, run against the
// REAL adapter functions the production turn path runs, through one shared
// metered pool. Nothing here writes SQL of its own except the setup rows.
//
// One turn, as a runner box drives it through the edge Worker
// (src/server/edge/turn-box-routes.ts): enqueue, claim, then per request an
// identity read plus the write (progress at the production writer's paced
// interval, a checkpoint per model call, a lease heartbeat every 20 s, the
// checkpoint also renewing), finalize. Beside the turns run the viewers (the
// 1.5 s live poll), the sidebar and page reads, the background-job admission
// and the minute sweeps.
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleepFor } from "node:timers/promises";
import type { ModelMessage } from "ai";
import type { SessionItem } from "../../src/domain/session-item";
import type { Recorder } from "./metrics";
import type { SeededChat, SeededUser } from "./seed";
import {
	chatBytes,
	dutyCycle,
	HEARTBEAT_MS,
	historyMessages,
	ITEM_BYTES,
	idleGapMs,
	itemKindAt,
	MESSAGE_BYTES,
	planTurn,
	progressIntervalMs,
	type Rng,
} from "./workload";

export type WriteShape = "tail" | "whole";

export type DriverOptions = {
	readonly users: readonly SeededUser[];
	/** C: turns each user may run at once. */
	readonly slots: number;
	readonly shape: WriteShape;
	readonly medianTurnMs: number;
	readonly turnHoursPerDay: number;
	readonly peak: number;
	readonly rng: Rng;
	readonly ops: Recorder;
};

const FILL = randomBytes(40_000).toString("hex");
const filler = (bytes: number, offset: number) => {
	const start = Math.abs(offset * 131) % (FILL.length - bytes);
	return FILL.slice(start, start + bytes);
};

const item = (kind: string, id: string, bytes: number, offset: number) =>
	(kind === "userMessage" || kind === "agentMessage"
		? { kind, id, text: filler(bytes, offset) }
		: {
				kind,
				id,
				tool: "bash",
				input: "ls",
				output: filler(bytes, offset),
				status: "completed",
			}) as unknown as SessionItem;

type Turn = Awaited<
	ReturnType<
		typeof import("../../src/server/adapters/api-turns")["readRunningApiTurnIdentity"]
	>
>;

export async function loadAdapters() {
	const turns = await import("../../src/server/adapters/api-turns");
	const delivery = await import(
		"../../src/server/adapters/conversation-delivery"
	);
	const sessions = await import("../../src/server/adapters/agent-sessions");
	const jobs = await import("../../src/server/adapters/background-job-store");
	return { ...turns, ...delivery, ...sessions, ...jobs };
}
export type Adapters = Awaited<ReturnType<typeof loadAdapters>>;

/**
 * The turn as the edge's box ops plan a write against it (the shape of
 * boxWriteTurn on the box-turn-tail design, 4a4a10f2): a turn whose row has
 * `items_from` is written from that item on, keeping what precedes it. The
 * box sends exactly the turn's own items, so the prefix is empty.
 */
function boxWriteTurn<T extends { items_from?: string; items: unknown }>(
	turn: T,
	items: readonly SessionItem[],
): T {
	if (!turn.items_from) return turn;
	const start = items.findIndex((entry) => entry.id === turn.items_from);
	if (start < 0) throw new Error("The turn's first item is not in its items.");
	return { ...turn, items: items.slice(0, start) };
}

type Context = {
	readonly options: DriverOptions;
	readonly api: Adapters;
	readonly signal: AbortSignal;
	readonly claimWaiters: Map<string, (turn: NonNullable<Turn>) => void>;
	readonly running: Map<string, Set<string>>;
	counter: number;
};

async function timed<T>(
	context: Context,
	kind: string,
	run: () => Promise<T>,
): Promise<T> {
	const startedAt = performance.now();
	try {
		const value = await run();
		context.options.ops.record(kind, performance.now() - startedAt);
		return value;
	} catch (error) {
		context.options.ops.error(kind);
		throw error;
	}
}

const sleep = (context: Context, ms: number) =>
	sleepFor(Math.max(0, ms), undefined, { signal: context.signal }).catch(
		() => {},
	);

const stopped = (context: Context) => context.signal.aborted;

/** One turn on one chat, the way a runner box and the edge drive it. */
async function runTurn(
	context: Context,
	user: SeededUser,
	chat: SeededChat,
	rng: Rng,
) {
	const { api, options } = context;
	const plan = planTurn(rng, { medianMs: options.medianTurnMs });
	const tail = options.shape === "tail";
	const turnNumber = ++context.counter;
	const startId = `t${turnNumber}-u`;
	const userItem = item("userMessage", startId, 300, turnNumber);
	await timed(context, "enqueue", () =>
		api.enqueueApiTurn({
			sessionId: chat.id,
			userId: user.id,
			connectionId: user.connectionId,
			revision: user.revision,
			modelId: "loadtest-model",
			routeId: "loadtest-route",
			messages: [{ role: "user", content: "go" } as ModelMessage],
			items: [],
			appendItems: [userItem],
			idempotencyKey: randomUUID(),
		}),
	);
	// Claim. Tail shape: the chat's own admission (the row is in the
	// durable-object shape, items = {"from": id}); whole shape: a runner box's
	// claim loop hands the turn over.
	let claimed: NonNullable<Turn> | null = null;
	if (tail) {
		for (let attempt = 0; attempt < 200 && !claimed && !stopped(context); ) {
			attempt++;
			claimed = await timed(context, "claim", () =>
				api.claimApiTurn(options.slots, 10_000, "durable-object", chat.id),
			);
			if (!claimed) await sleep(context, 50);
		}
	} else {
		claimed = await new Promise<NonNullable<Turn> | null>((resolve) => {
			context.claimWaiters.set(chat.id, resolve);
			context.signal.addEventListener("abort", () => resolve(null), {
				once: true,
			});
		});
	}
	if (!claimed || stopped(context)) return;
	const identity = {
		...claimed,
		...(tail ? { items_from: startId } : {}),
	} as NonNullable<Turn>;
	const leaseId = identity.lease_id as string;
	const read = () =>
		timed(context, "identity", () =>
			api.readRunningApiTurnIdentity(identity.id, leaseId),
		);

	// The turn's own items, and (whole shape) the chat's, which the box sends
	// with every write.
	const turnItems: SessionItem[] = [userItem];
	const chatItems: SessionItem[] = tail
		? []
		: Array.from({ length: chat.items }, (_, n) =>
				item(itemKindAt(n), `i${n}`, ITEM_BYTES[itemKindAt(n)], n),
			);
	const whole = (extra?: SessionItem) => [
		...chatItems,
		...turnItems,
		...(extra ? [extra] : []),
	];
	const own = (extra?: SessionItem) => [
		...turnItems,
		...(extra ? [extra] : []),
	];
	const list = tail ? own : whole;
	const messages: ModelMessage[] = Array.from(
		{ length: historyMessages(chat.items) },
		(_, n) =>
			({
				role: n % 2 ? "assistant" : "user",
				content: [
					{ type: "text", text: filler(MESSAGE_BYTES, n + turnNumber) },
				],
			}) as ModelMessage,
	);
	const baseBytes = chatBytes(chat.items);
	let writeMs = 0;
	let beatAt = Date.now();
	const heartbeat = async () => {
		if ((await read()) === null) throw new Error("lost lease");
		await timed(context, "renew", () => api.renewApiTurn(identity));
		beatAt = Date.now();
	};

	for (const step of plan.steps) {
		// Streaming: progress at the production writer's interval.
		const streamEnd = Date.now() + step.streamMs;
		const partial = item(
			"agentMessage",
			`t${turnNumber}-s${turnItems.length}`,
			ITEM_BYTES.agentMessage,
			turnItems.length,
		);
		while (Date.now() < streamEnd && !stopped(context)) {
			const snapshot = list(partial);
			const interval = progressIntervalMs({
				snapshotBytes: 2_200 * turnItems.length,
				chatBytes: baseBytes,
				writeMs,
				tail,
			});
			const current = await read();
			if (!current) throw new Error("lost lease");
			const startedAt = performance.now();
			await timed(context, "progress", () =>
				api.publishApiTurnProgress(
					boxWriteTurn({ ...identity, items: [] }, snapshot) as never,
					snapshot,
				),
			);
			writeMs = 0.7 * writeMs + 0.3 * (performance.now() - startedAt);
			await sleep(context, Math.min(interval, streamEnd - Date.now()));
		}
		// Tools run: only heartbeats.
		const toolEnd = Date.now() + step.toolMs;
		while (Date.now() < toolEnd && !stopped(context)) {
			const wait = Math.min(
				toolEnd - Date.now(),
				HEARTBEAT_MS - (Date.now() - beatAt),
			);
			await sleep(context, wait);
			if (Date.now() - beatAt >= HEARTBEAT_MS - 50) await heartbeat();
		}
		if (stopped(context)) return;
		// The step's items, then its checkpoint (which also renews, as the route does).
		turnItems.push(
			item(
				"agentMessage",
				`t${turnNumber}-a${turnItems.length}`,
				ITEM_BYTES.agentMessage,
				turnItems.length,
			),
			item(
				"dynamicToolCall",
				`t${turnNumber}-c${turnItems.length}`,
				ITEM_BYTES.dynamicToolCall,
				turnItems.length,
			),
			item(
				"dynamicToolCall",
				`t${turnNumber}-r${turnItems.length}`,
				ITEM_BYTES.dynamicToolCall,
				turnItems.length + 1,
			),
		);
		messages.push(
			{
				role: "assistant",
				content: [
					{ type: "text", text: filler(MESSAGE_BYTES, turnItems.length) },
				],
			} as ModelMessage,
			{
				role: "user",
				content: [
					{ type: "text", text: filler(MESSAGE_BYTES, turnItems.length + 1) },
				],
			} as ModelMessage,
		);
		const checkpointItems = list();
		if (!(await read())) throw new Error("lost lease");
		await timed(context, "checkpoint", () =>
			api.checkpointApiTurn(
				boxWriteTurn({ ...identity, items: [] }, checkpointItems) as never,
				messages,
				checkpointItems,
			),
		);
		await timed(context, "renew", () => api.renewApiTurn(identity));
		beatAt = Date.now();
	}
	const settled = list();
	if (!(await read())) throw new Error("lost lease");
	await timed(context, "finalize", () =>
		api.finalizeApiTurn(
			boxWriteTurn({ ...identity, items: [] }, settled) as never,
			"completed",
			settled,
			messages,
		),
	);
}

/** A user's turn slot: idle, then a turn on a chat not already running one, again. */
async function slotLoop(context: Context, user: SeededUser, index: number) {
	const { options } = context;
	const rng = options.rng;
	const duty = dutyCycle({
		turnHoursPerDay: options.turnHoursPerDay,
		slots: options.slots,
		peak: options.peak,
	});
	const busy = context.running.get(user.id) as Set<string>;
	// Spread the first turns over a turn's length, as users start at random times.
	await sleep(context, rng() * options.medianTurnMs * (1 - duty + 0.1) + index);
	while (!stopped(context)) {
		const idle = user.chats.filter((chat) => !busy.has(chat.id));
		if (!idle.length) {
			await sleep(context, 1_000);
			continue;
		}
		const chat = idle[Math.floor(rng() * idle.length)];
		busy.add(chat.id);
		const startedAt = Date.now();
		try {
			await runTurn(context, user, chat, rng);
		} catch (error) {
			if (!stopped(context)) {
				options.ops.error("turn");
				if (options.ops.summary("turn").errors <= 3)
					console.warn("turn failed:", (error as Error).message.slice(0, 200));
			}
		} finally {
			busy.delete(chat.id);
		}
		await sleep(context, idleGapMs(rng, Date.now() - startedAt, duty));
	}
}

/** Runner boxes: a claim loop hands queued turns (box shape) to their waiting slot. */
async function claimerLoop(context: Context) {
	const { api, options } = context;
	while (!stopped(context)) {
		const turn = await timed(context, "claim", () =>
			api.claimApiTurn(options.slots, 10_000, "node", undefined, [], "box"),
		).catch(() => null);
		const waiter = turn ? context.claimWaiters.get(turn.session_id) : undefined;
		if (turn && waiter) {
			context.claimWaiters.delete(turn.session_id);
			waiter(turn);
		} else await sleep(context, turn ? 0 : 1_000);
	}
}

/** One viewing browser tab: the live socket's poll loop (live-progress-viewer.ts) plus page and sidebar reads. */
async function viewerLoop(context: Context, user: SeededUser) {
	const { api, options } = context;
	const rng = options.rng;
	const busy = context.running.get(user.id) as Set<string>;
	let sidebarAt = 0;
	await sleep(context, rng() * 5_000);
	while (!stopped(context)) {
		const running = [...busy];
		const chatId =
			running.length > 0
				? running[Math.floor(rng() * running.length)]
				: user.chats[Math.floor(rng() * user.chats.length)].id;
		// Opening the chat: its page and its live socket's snapshot.
		await timed(context, "page", () =>
			api.agentSessionPageForOwner(user.id, chatId, { turns: 6 }),
		).catch(() => {});
		const snapshot = (await timed(context, "viewer.snapshot", () =>
			api.conversationSnapshot(user.id, chatId),
		).catch(() => null)) as {
			revision: string;
			window?: { itemsRev?: string };
		} | null;
		let revision = BigInt(snapshot?.revision ?? 0);
		let itemsRev = snapshot?.window?.itemsRev ?? null;
		const watchUntil = Date.now() + 20_000 + rng() * 40_000;
		let watching = busy.has(chatId);
		while (Date.now() < watchUntil && !stopped(context)) {
			if (Date.now() - sidebarAt > 30_000) {
				sidebarAt = Date.now();
				await timed(context, "sidebar", () =>
					api.listSidebarAgentSessions(user.id, user.projectId),
				).catch(() => {});
			}
			const state = await timed(context, "viewer.state", () =>
				api.conversationDeliveryState(user.id, chatId),
			).catch(() => null);
			if (state) {
				watching = state.turnStatus === "running";
				if (BigInt(state.revision) > revision) {
					const update = (await timed(context, "viewer.update", () =>
						itemsRev
							? api.conversationUpdateSince(user.id, chatId, itemsRev)
							: api.conversationSnapshot(user.id, chatId),
					).catch(() => null)) as {
						revision: string;
						window?: { itemsRev?: string };
					} | null;
					if (update) {
						revision = BigInt(update.revision);
						itemsRev = update.window?.itemsRev ?? itemsRev;
					}
				}
			}
			await sleep(context, watching ? 1_500 : 10_000);
		}
	}
}

/** Background jobs: admission (insert + claim by id), a lease renewal every 30 s, finish. */
async function jobLoop(context: Context, user: SeededUser) {
	const { api, options } = context;
	const rng = options.rng;
	await sleep(context, rng() * 120_000);
	while (!stopped(context)) {
		const id = randomUUID();
		await timed(context, "job.insert", () =>
			api.insertJob({ id, kind: "loadtest" } as never),
		).catch(() => {});
		const [claim] = await timed(context, "job.claim", () =>
			api.claimJobs({ limit: 1, id }),
		).catch(() => []);
		if (claim) {
			const runMs = 30_000 + rng() * 20_000;
			const end = Date.now() + runMs;
			while (Date.now() < end && !stopped(context)) {
				await sleep(context, Math.min(30_000, end - Date.now()));
				if (stopped(context)) return;
				await timed(context, "job.renew", () => api.renewJobLease(claim)).catch(
					() => {},
				);
			}
			await timed(context, "job.finish", () =>
				api.finishJob(claim, "done"),
			).catch(() => {});
		}
		await sleep(context, 90_000 + rng() * 60_000 + user.chats.length);
	}
}

/** The minute sweeps every box and the cron run: lease expiry and the due-job claim. */
async function sweepLoop(context: Context, phase: number) {
	const { api } = context;
	await sleep(context, phase);
	while (!stopped(context)) {
		await timed(context, "sweep", () => api.expireApiTurnLeases()).catch(
			() => {},
		);
		const due = await timed(context, "job.claim", () =>
			api.claimJobs({ limit: 10 }),
		).catch(() => []);
		for (const claim of due)
			await timed(context, "job.finish", () =>
				api.finishJob(claim, "done"),
			).catch(() => {});
		await sleep(context, 60_000);
	}
}

/**
 * One throwaway pass over every adapter the workload calls, so the first
 * use of each (lazy module loads, plan caches) happens before the measured
 * window and not inside it. Its numbers are discarded by the caller.
 */
export async function prime(options: DriverOptions, api: Adapters) {
	const context: Context = {
		options: { ...options, medianTurnMs: 1_500 },
		api,
		signal: new AbortController().signal,
		claimWaiters: new Map(),
		running: new Map(options.users.map((user) => [user.id, new Set<string>()])),
		counter: -1,
	};
	const user = options.users[0];
	const chat = user.chats[0];
	const claimer =
		options.shape === "whole"
			? (async () => {
					for (let attempt = 0; attempt < 40; attempt++) {
						const turn = await api.claimApiTurn(
							options.slots,
							10_000,
							"node",
							undefined,
							[],
							"box",
						);
						const waiter = turn
							? context.claimWaiters.get(turn.session_id)
							: undefined;
						if (turn && waiter) return waiter(turn);
						await sleepFor(100);
					}
				})()
			: Promise.resolve();
	await runTurn(context, user, chat, options.rng).catch(() => {});
	await claimer.catch(() => {});
	await api.agentSessionPageForOwner(user.id, chat.id, { turns: 6 });
	await api.conversationSnapshot(user.id, chat.id);
	await api.conversationDeliveryState(user.id, chat.id);
	await api.listSidebarAgentSessions(user.id, user.projectId);
	await api.expireApiTurnLeases();
	await api.claimJobs({ limit: 1 });
}

/** Starts every loop; resolves when `signal` aborts and the loops have returned. */
export async function runWorkload(
	options: DriverOptions,
	api: Adapters,
	signal: AbortSignal,
) {
	const context: Context = {
		options,
		api,
		signal,
		claimWaiters: new Map(),
		running: new Map(options.users.map((user) => [user.id, new Set<string>()])),
		counter: 0,
	};
	const loops: Promise<unknown>[] = [];
	for (const [index, user] of options.users.entries()) {
		for (let slot = 0; slot < options.slots; slot++)
			loops.push(slotLoop(context, user, index * 7 + slot));
		const tabs = options.rng() < 0.5 ? 2 : 1;
		for (let tab = 0; tab < tabs; tab++) loops.push(viewerLoop(context, user));
		loops.push(jobLoop(context, user));
	}
	if (options.shape === "whole") {
		const claimers = Math.min(
			10,
			Math.max(2, Math.round(options.users.length / 10)),
		);
		for (let n = 0; n < claimers; n++) loops.push(claimerLoop(context));
	}
	// The cron and one runner box each run the minute sweeps.
	loops.push(sweepLoop(context, 5_000), sweepLoop(context, 35_000));
	await Promise.allSettled(loops);
}

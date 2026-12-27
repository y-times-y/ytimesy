import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import {
	listChats,
	turnStatusOf,
} from "../../packages/desktop/src/local/store-chats/chat-reads.ts";
import { ChatStore } from "../../packages/desktop/src/local/store-chats/store.ts";
import {
	HELD_VIEW_FRESH_MS,
	openedTurnStatus,
} from "../../src/domain/chat-switch-view";
import { createComputerTurns } from "../../src/domain/computer-turns";
import {
	type LocalChatListEntry,
	localTurnStatus,
	withLocalRunning,
} from "../../src/domain/local-chat-reads";
import { localConnection } from "../../src/domain/local-connection";
import { reconcileOpenView } from "../../src/domain/open-view-reconcile";
import {
	isTurnRunning,
	type SessionItem,
	type SessionTurnStatus,
} from "../../src/domain/session-item";
import { sidebarChatStatus } from "../../src/domain/sidebar-chat-status";
import { sidebarChatIsRunning } from "../../src/domain/sidebar-chats";
import { createLocalSessionSource } from "../../src/features/sessions/local-session-source";
import { createUserHubStore } from "../../src/features/workspace/user-hub-store";
import { createLocalQueue } from "../../src/server/jobs/local-queue";
import {
	guardLocalTurn,
	LOCAL_TURN_CHECK_MS,
	LOCAL_TURN_SILENT_MS,
	liveLocalTurns,
} from "../../src/server/jobs/local-turn-guard";

/**
 * The simulated computer of docs/simulation-testing.md: the REAL store, turn
 * guard, queue, list source, status functions and hub store, driven by a fake
 * clock. Only the model run, the server and the page's glue are stand-ins.
 */

// Durability is not under test: no fsync makes a store write a few microseconds.
const exec = DatabaseSync.prototype.exec;
if (!(exec as { sim?: true }).sim) {
	const quick = function (this: DatabaseSync, sql: string) {
		return exec.call(
			this,
			sql
				.replace("synchronous=FULL", "synchronous=OFF")
				.replace("synchronous=NORMAL", "synchronous=OFF")
				.replace("fullfsync=1", "fullfsync=0"),
		);
	};
	(quick as { sim?: true }).sim = true;
	DatabaseSync.prototype.exec = quick;
}

export const CHAT_IDS = [
	"11111111-1111-4111-8111-111111111111",
	"22222222-2222-4222-8222-222222222222",
] as const;
/** The second chat is also registered with the server (it hears of its turns, late); the first runs here alone. */
const REGISTERED = new Set<string>([CHAT_IDS[1]]);
const ROUTE = "local/anthropic/x";
/** A running turn must show as Working once this long (the list cache is 3 s). */
export const GRACE_MS = 3_500;
/** After this long with nothing changing, every surface equals the store. */
export const QUIET_MS = 8_000;
/** The page reads the open chat at least this often. */
const POLL_MS = 2_000;
const SWEEP_MS = 30_000;
const SWEEP_AFTER_MS = 2 * 60_000;
const SEND_WAIT_MS = 8_000;

type Run = {
	chatId: string;
	turnId: string;
	epoch: number;
	firstId: string;
	items: SessionItem[];
	view?: {
		holdWork(): () => void;
		publishProgress(i: readonly SessionItem[]): void;
		finalize(
			s: "completed" | "failed" | "cancelled",
			i: readonly SessionItem[],
			saved?: unknown,
		): Promise<unknown>;
		checkpoint(s: unknown, i: readonly SessionItem[]): Promise<unknown>;
	};
	resolve?: (v: string) => void;
	reject?: (e: unknown) => void;
	tools: number;
	holds: (() => void)[];
	lastSignal: number;
	stopped: boolean;
	honorStop: boolean;
	done: boolean;
	n: number;
};

type Kind = "working" | "connection" | "done";

export class World {
	readonly store: ChatStore;
	private dir: string;
	alive = true;
	restarting = false;
	epoch = 0;
	/** Bumped whenever the runner dies or comes back. */
	runnerGen = 0;
	aliveSince = 0;
	runs = new Map<string, Run>();
	private queue!: ReturnType<typeof createLocalQueue>;
	private sweep: ReturnType<typeof setInterval> | undefined;
	readonly source: ReturnType<typeof createLocalSessionSource>;
	readonly hub = createUserHubStore();
	/** What the page knows of the store's word on each turn (the real one, told by the real source). */
	readonly turns = createComputerTurns(() => Date.now());
	/** A view from elsewhere landed since the page last drew. */
	private justLanded = false;
	/** How many views from elsewhere landed. */
	private landed = 0;
	/** The open chat whose own read landed since the page last drew. */
	private justRead: string | null = null;
	violations: string[] = [];
	private seq = 0;
	/** What the store said last, per chat: state, transitions seen, since when running. */
	private seen = new Map<
		string,
		{ state: string; gen: number; runningSince: number; changedAt: number }
	>();
	private everHeld = new Map<string, number>();
	/** The server: its status per chat, and what it will hear/say next, in order. */
	private serverStatus = new Map<string, SessionTurnStatus>();
	private serverMsgs: {
		at: number;
		chatId: string;
		status: SessionTurnStatus;
	}[] = [];
	// The page.
	entries: readonly LocalChatListEntry[] = [];
	private serverRows = new Map<string, SessionTurnStatus>();
	open: string | null = null;
	session: { id: string | null; turnStatus: SessionTurnStatus } = {
		id: null,
		turnStatus: "idle",
	};
	/** When the shown view was last read (the open chat's read, a send's answer). */
	private readAt = 0;
	private held = new Map<
		string,
		{ turnStatus: SessionTurnStatus; heldAt: number }
	>();
	private lastPoll = 0;
	private justSwitched = false;
	private kinds = new Map<
		string,
		{ kind: Kind; token: string; at: number }[]
	>();
	private sends: {
		chatId: string;
		at: number;
		heldAtStart: boolean;
		deadSince: number | null;
	}[] = [];

	private constructor() {
		this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-sim-"));
		this.store = ChatStore.open(this.dir, crypto.randomBytes(32), {
			now: () => Date.now(),
		});
		const bridge = new Proxy(
			{
				list: async () =>
					this.alive ? listChats(this.store) : { available: false as const },
				page: async ({ chatId }: { chatId: string }) => {
					const info = this.store.chatInfo(chatId);
					if (!info) return { local: false, reason: "absent" };
					return {
						local: true,
						chatId,
						items: [],
						hasOlderItems: false,
						pageFound: true,
						token: { rev: 0, count: 0 },
						turnStatus: turnStatusOf(info),
						fields: null,
					};
				},
				queued: async () => [],
				rememberView: async () => undefined,
				send: async (input: {
					chatId: string;
					text: string;
					messageId: string;
					clientTurnId: string;
					modelId: string;
				}) => {
					if (!this.alive) throw new Error("runner is off");
					const result = await this.queue.submit({
						...input,
						sentBy: "person",
					});
					return result as never;
				},
			} as Record<string, unknown>,
			{ get: (target, key: string) => target[key] ?? (async () => undefined) },
		);
		this.source = createLocalSessionSource({
			bridge: bridge as never,
			// The server holds no record of these chats' content: it names no chat.
			server: {
				session: async () => ({
					agentSessionId: null,
					items: [],
					turnStatus: "idle",
				}),
				queued: async () => [],
			} as never,
			turns: this.turns,
		});
	}

	/** The runner's event reaches the page (workspace-home.tsx, onTurnProgress). */
	private runnerSays(chatId: string, turn: "running" | "ended") {
		if (!this.alive) return;
		this.turns.heard(chatId, turn);
		this.source.noteLocalTurn(chatId);
	}

	/** A view of the open chat lands on the page: workspace-home.tsx applySessionView. */
	private land(turnStatus: SessionTurnStatus) {
		if (!this.open) return;
		const next = reconcileOpenView({
			current: {
				agentSessionId: this.open,
				items: [] as SessionItem[],
				turnStatus: this.session.turnStatus,
			},
			received: { agentSessionId: this.open, items: [], turnStatus },
			progressFresh: false,
			stopRequested: false,
			computerTurnRuns:
				!process.env.SIM_NO_RULE && this.turns.of(this.open) === "running",
		});
		if (next) this.session = { id: this.open, turnStatus: next.turnStatus };
	}

	/** An older read, the server's record or the browser's copy of the open chat lands now, whatever it says. */
	fromElsewhere(turnStatus: SessionTurnStatus) {
		this.land(turnStatus);
		this.landed++;
		this.justLanded = true;
	}

	static async create() {
		vi.useFakeTimers({
			toFake: [
				"setTimeout",
				"setInterval",
				"clearTimeout",
				"clearInterval",
				"Date",
			],
		});
		vi.setSystemTime(1_800_000_000_000);
		liveLocalTurns.clear();
		const world = new World();
		world.boot();
		return world;
	}

	dispose() {
		clearInterval(this.sweep);
		for (const id of liveLocalTurns) liveLocalTurns.delete(id);
		this.store.close();
		fs.rmSync(this.dir, { recursive: true, force: true });
		vi.clearAllTimers();
		vi.useRealTimers();
	}

	private boot() {
		this.epoch++;
		const { settled } = this.store.recoverOrphans(`e${this.epoch}`);
		this.afterRecover(settled);
		this.alive = true;
		this.restarting = false;
		this.runnerGen++;
		this.aliveSince = Date.now();
		this.queue = this.makeQueue();
		void this.queue.pump().catch(() => undefined);
		this.sweep = setInterval(() => {
			const { settled: swept } = this.store.recoverOrphans(`e${this.epoch}`, {
				live: liveLocalTurns,
				olderThanMs: SWEEP_AFTER_MS,
			});
			this.afterRecover(swept);
		}, SWEEP_MS);
	}

	private afterRecover(settled: readonly { chatId: string; turnId: string }[]) {
		for (const turn of settled) {
			this.noteStore(turn.chatId);
			this.tellServer(turn.chatId, "failed");
		}
		for (const id of CHAT_IDS) this.noteStore(id);
	}

	private makeQueue() {
		return createLocalQueue({
			store: this.store as never,
			idle: (chatId) => {
				const state = this.store.chatInfo(chatId)?.state ?? "";
				return (
					state === "idle" ||
					state === "failed" ||
					state === "interrupted" ||
					state === ""
				);
			},
			start: async (request) => this.startLocal(request as never),
			dropped: () => undefined,
		});
	}

	// ---- the runner ---------------------------------------------------

	private async startLocal(request: {
		chatId: string;
		text: string;
		messageId?: string;
	}) {
		if (!this.alive) return { started: false as const, reason: "off" as const };
		const state = this.store.chatInfo(request.chatId)?.state;
		if (state === "running")
			return { started: false as const, reason: "turn-running" as const };
		const turnId = `turn-${++this.seq}`;
		const userId = `${turnId}:u`;
		const user = {
			kind: "userMessage",
			id: userId,
			text: request.text,
		} as unknown as SessionItem;
		const first = this.store.chatInfo(request.chatId) === null;
		this.store.receiveTurn({
			chatId: request.chatId,
			turnId,
			epoch: `e${this.epoch}`,
			fromId: userId,
			items: [user],
			messages: first ? [{ role: "user", content: request.text }] : [],
			messagesFrom: first ? 0 : 1,
		});
		this.noteStore(request.chatId);
		this.runnerSays(request.chatId, "running");
		this.tellServer(request.chatId, "running");
		const run: Run = {
			chatId: request.chatId,
			turnId,
			epoch: this.epoch,
			firstId: userId,
			items: [user],
			tools: 0,
			holds: [],
			lastSignal: Date.now(),
			stopped: false,
			honorStop: this.seq % 2 === 0,
			done: false,
			n: 0,
		};
		this.runs.set(request.chatId, run);
		const session = this.fakeSession(run);
		void guardLocalTurn(
			session as never,
			(view) =>
				new Promise<string>((resolve, reject) => {
					run.view = view as never;
					run.resolve = resolve;
					run.reject = reject;
				}),
			{
				now: () => Date.now(),
				onUnsettled: (info) => {
					if (info.why !== "silent" || !this.live(run)) return;
					const idle = Date.now() - run.lastSignal;
					if (
						run.tools > 0 ||
						run.holds.length > 0 ||
						idle < LOCAL_TURN_SILENT_MS
					)
						this.violations.push(
							`(c) a turn with ${run.tools} running tool(s) and ${run.holds.length} held child(ren), last sign of life ${Math.round(idle / 1000)}s ago, was cut as silent`,
						);
				},
			},
		).then(
			(outcome) => this.ended(run, outcome),
			() => this.ended(run, "failed"),
		);
		return {
			started: true as const,
			turnId,
			messageId: request.messageId ?? turnId,
		};
	}

	private live(run: Run) {
		return this.alive && run.epoch === this.epoch;
	}

	private fakeSession(run: Run) {
		const write = (items: readonly SessionItem[]) => {
			if (!this.live(run)) return;
			run.items = [...items];
			this.store.appendProgress(run.chatId, run.turnId, run.firstId, items);
		};
		let stopped = false;
		return {
			turn: { id: run.turnId, session_id: run.chatId },
			publishProgress: (items: readonly SessionItem[]) => write(items),
			checkpoint: async (_saved: unknown, items: readonly SessionItem[]) => {
				if (!this.live(run)) return undefined;
				run.items = [...items];
				this.store.checkpoint({
					chatId: run.chatId,
					turnId: run.turnId,
					fromId: run.firstId,
					items,
					messages: [],
					messagesFrom: 1,
				});
				return undefined;
			},
			finalize: async (
				state: "completed" | "failed" | "cancelled",
				items: readonly SessionItem[],
			) => {
				if (!this.live(run)) return state;
				this.store.finalizeTurn({
					chatId: run.chatId,
					turnId: run.turnId,
					state,
					fromId: run.firstId,
					items,
				});
				run.done = true;
				this.noteStore(run.chatId);
				this.runnerSays(run.chatId, "ended");
				this.tellServer(
					run.chatId,
					state === "failed" ? "failed" : "completed",
				);
				return state;
			},
			history: async () => ({ items: run.items, messages: [] }),
			adapters: () => ({}),
			cancelNow: () => {
				stopped = true;
			},
			wasStopped: () => stopped || run.stopped,
			holdWork: () => () => undefined,
		};
	}

	private ended(run: Run, outcome: unknown) {
		run.done = true;
		if (this.runs.get(run.chatId) === run) this.runs.delete(run.chatId);
		if (!this.live(run)) return;
		this.noteStore(run.chatId);
		void this.queue.turnEnded(run.chatId, {
			stopped: run.stopped || outcome === "cancelled",
		});
	}

	// ---- what the model run does -------------------------------------

	private item(run: Run, kind: string, extra: object = {}) {
		return {
			kind,
			id: `${run.turnId}:${++run.n}`,
			...extra,
		} as unknown as SessionItem;
	}
	private active(chatIdx: number) {
		const run = this.runs.get(CHAT_IDS[chatIdx % CHAT_IDS.length] as string);
		return run && this.live(run) && !run.done && run.view ? run : null;
	}
	private signal(run: Run) {
		run.lastSignal = Date.now();
	}

	send(chatIdx: number) {
		const chatId = CHAT_IDS[chatIdx % CHAT_IDS.length] as string;
		const info = this.store.chatInfo(chatId);
		const record = {
			chatId,
			at: Date.now(),
			heldAtStart: Boolean(info && info.fromStart && !info.incomplete),
			deadSince: this.alive ? null : Date.now(),
		};
		this.sends.push(record);
		void this.source
			.send({
				chatId,
				projectId: "p",
				harnessId: "codex",
				text: `m${++this.seq}`,
				modelId: ROUTE,
				messageId: `msg-${++this.seq}`,
				...(info ? {} : { newChat: { projectId: "p", folder: "/f" } }),
			} as never)
			.then((result) => {
				this.sends = this.sends.filter((s) => s !== record);
				if ("view" in result && this.open === chatId)
					this.session = {
						id: chatId,
						turnStatus: (result.view as { turnStatus: SessionTurnStatus })
							.turnStatus,
					};
				if ("view" in result) this.readAt = Date.now();
				if (
					"declined" in result &&
					result.declined.startsWith("not-held-whole") &&
					record.heldAtStart
				) {
					const deadThroughout =
						!this.alive &&
						this.runnerDeadSince <= record.at &&
						Date.now() - record.at >= SEND_WAIT_MS - 200;
					if (!deadThroughout)
						this.violations.push(
							`(h) a send to a chat this computer holds was declined as "${result.declined}" while the runner was restarting or back`,
						);
				}
			});
	}
	runnerDeadSince = 0;

	progress(i: number) {
		const run = this.active(i);
		if (!run?.view) return;
		run.items = [...run.items, this.item(run, "agentMessage", { text: "x" })];
		run.view.publishProgress(run.items);
		this.signal(run);
	}
	toolStart(i: number) {
		const run = this.active(i);
		if (!run?.view) return;
		run.items = [
			...run.items,
			this.item(run, "commandExecution", {
				status: "inProgress",
				command: "sleep",
			}),
		];
		run.tools++;
		run.view.publishProgress(run.items);
		this.signal(run);
	}
	toolEnd(i: number) {
		const run = this.active(i);
		if (!run?.view || run.tools === 0) return;
		const at = run.items.findIndex(
			(it) => (it as { status?: string }).status === "inProgress",
		);
		if (at < 0) return;
		run.items = run.items.map((it, k) =>
			k === at ? ({ ...it, status: "completed" } as SessionItem) : it,
		);
		run.tools--;
		run.view.publishProgress(run.items);
		this.signal(run);
	}
	hold(i: number) {
		const run = this.active(i);
		if (!run?.view) return;
		run.holds.push(run.view.holdWork());
	}
	release(i: number) {
		const run = this.active(i);
		const release = run?.holds.pop();
		if (!run || !release) return;
		release();
		this.signal(run);
	}
	async finish(i: number) {
		const run = this.active(i);
		if (!run?.view) return;
		for (const release of run.holds.splice(0)) release();
		run.items = run.items.map((it) =>
			(it as { status?: string }).status === "inProgress"
				? ({ ...it, status: "completed" } as SessionItem)
				: it,
		);
		run.tools = 0;
		await run.view.finalize("completed", run.items);
		run.resolve?.("completed");
	}
	fail(i: number) {
		const run = this.active(i);
		run?.reject?.(new Error("model crashed"));
	}
	async stop(i: number) {
		const run = this.active(i);
		if (!run?.view) return;
		run.stopped = true;
		if (run.honorStop) {
			await run.view.finalize("cancelled", run.items);
			run.resolve?.("cancelled");
		}
	}
	die(restarting: boolean) {
		if (!this.alive) return;
		this.alive = false;
		this.restarting = restarting;
		this.runnerGen++;
		this.runnerDeadSince = Date.now();
		clearInterval(this.sweep);
		// The process is gone: its memory with it.
		liveLocalTurns.clear();
		this.runs.clear();
	}
	back() {
		if (this.alive) return;
		this.boot();
	}

	// ---- the server and the hub --------------------------------------

	private tellServer(chatId: string, status: SessionTurnStatus) {
		if (!REGISTERED.has(chatId)) return;
		const last = this.serverMsgs.at(-1)?.at ?? 0;
		const delay = 200 + ((this.seq * 7919) % 2_800);
		this.serverMsgs.push({
			at: Math.max(last, Date.now() + delay),
			chatId,
			status,
		});
	}
	private pumpServer() {
		while (
			this.serverMsgs.length &&
			(this.serverMsgs[0] as { at: number }).at <= Date.now()
		) {
			const msg = this.serverMsgs.shift() as {
				chatId: string;
				status: SessionTurnStatus;
			};
			this.serverStatus.set(msg.chatId, msg.status);
			// The hub's push makes the page read the sidebar list again.
			this.serverRows.set(msg.chatId, msg.status);
			this.hub.receive({
				type: "state",
				chats: { [msg.chatId]: { turnStatus: msg.status } },
			} as never);
		}
	}

	// ---- the store, as the invariants see it -------------------------

	storeState(chatId: string) {
		return this.store.chatInfo(chatId)?.state;
	}
	private noteStore(chatId: string) {
		const state = this.storeState(chatId) ?? "none";
		const was = this.seen.get(chatId);
		const now = Date.now();
		if (!was) {
			this.seen.set(chatId, {
				state,
				gen: 0,
				runningSince: state === "running" ? now : 0,
				changedAt: now,
			});
			if (state !== "none") this.everHeld.set(chatId, now);
			return;
		}
		if (was.state === state) return;
		this.seen.set(chatId, {
			state,
			gen: was.gen + 1,
			runningSince: state === "running" ? now : 0,
			changedAt: now,
		});
		if (state !== "none")
			this.everHeld.set(chatId, this.everHeld.get(chatId) ?? now);
	}

	// ---- the page -----------------------------------------------------

	private localState() {
		return {
			paired: true,
			runner: this.alive ? "on" : "off",
			restarting: this.restarting,
		} as never;
	}
	private storeChatTurnStatus(id: string): SessionTurnStatus | undefined {
		const entry = this.entries.find(
			(e) => e.id === id && e.complete && !e.movedToCloud,
		);
		return entry ? localTurnStatus(entry.state) : undefined;
	}
	private listedRows() {
		const rows = CHAT_IDS.map((id) => ({
			id,
			turnStatus: this.serverRows.get(id) ?? ("idle" as SessionTurnStatus),
		}));
		return withLocalRunning(rows, this.entries as never);
	}
	/** workspace-home.tsx showChatView: the status shown when a chat is opened. */
	switchTo(chatId: string) {
		if (this.open && this.open !== chatId)
			this.held.set(this.open, {
				turnStatus: this.session.turnStatus,
				heldAt: this.readAt,
			});
		this.open = chatId;
		this.session = {
			id: chatId,
			turnStatus: openedTurnStatus(
				{
					hub: this.hub.turnStatus(chatId),
					listed:
						this.listedRows().find((r) => r.id === chatId)?.turnStatus ??
						"idle",
					store: this.storeChatTurnStatus(chatId),
					// The age of the held view, for a fix that weighs it (read by main's function too: ignored there).
					heldFresh:
						Date.now() - (this.held.get(chatId)?.heldAt ?? 0) <=
						HELD_VIEW_FRESH_MS,
				} as never,
				this.held.get(chatId),
			),
		};
		this.readAt = this.held.get(chatId)?.heldAt ?? 0;
		this.justSwitched = true;
		this.lastPoll = Date.now();
	}
	/** The open chat's own read, through the real source and the page's one rule. */
	private async poll() {
		if (!this.open || !this.alive) return;
		// A chat the store does not hold is read from the server, as on the page.
		const view = await this.source.session({
			sessionId: this.open,
			projectId: "p",
		});
		this.land(view.turnStatus);
		if (view.agentSessionId === this.open) {
			this.justRead = this.open;
			this.readAt = Date.now();
		}
		this.lastPoll = Date.now();
	}
	private rowKind(chatId: string): Kind {
		const rowTurn = this.listedRows().find((r) => r.id === chatId)?.turnStatus;
		const running = sidebarChatIsRunning({
			chatId,
			...(rowTurn ? { turnStatus: rowTurn } : {}),
			busyChatIds: [],
			...(this.open ? { openChatId: this.open } : {}),
			openTurnStatus: this.session.turnStatus,
		});
		const status = sidebarChatStatus({
			running,
			connection: localConnection(this.localState(), true),
		});
		return status.kind === "working"
			? "working"
			: status.kind === "connection"
				? "connection"
				: "done";
	}
	private openKind(): Kind {
		if (localConnection(this.localState(), true)) return "connection";
		return isTurnRunning(this.session.turnStatus) ? "working" : "done";
	}

	/** The page draws: the lists and the open chat's read when due, then every invariant about what it shows. */
	async render(full: boolean) {
		this.pumpServer();
		if (full)
			for (const id of CHAT_IDS)
				this.serverRows.set(id, this.serverStatus.get(id) ?? "idle");
		// As useLocalChatEntries: a computer that did not answer leaves the last list.
		this.entries = (await this.source.entries()) ?? this.entries;
		if (full || Date.now() - this.lastPoll >= POLL_MS) await this.poll();
		this.check(full);
		this.justSwitched = false;
		this.justLanded = false;
		this.justRead = null;
	}

	private check(full: boolean) {
		const now = Date.now();
		for (const id of CHAT_IDS) this.noteStore(id);
		const connection = localConnection(this.localState(), true);
		// (g) a list read never loses chats the store has held for a while.
		if (this.alive)
			for (const [id, since] of this.everHeld)
				if (now - since > GRACE_MS && !this.entries.some((e) => e.id === id))
					this.violations.push(
						`(g) the chat list answered without a chat the store has held for ${Math.round((now - since) / 1000)}s`,
					);
		for (const id of CHAT_IDS) {
			const seen = this.seen.get(id);
			if (!seen) continue;
			const row = this.rowKind(id);
			const open = this.open === id ? this.openKind() : null;
			const running = seen.state === "running";
			// (a) a running turn is never shown as done.
			if (running && !connection && now - seen.runningSince >= GRACE_MS) {
				if (row === "done")
					this.violations.push(
						`(a) chat ${CHAT_IDS.indexOf(id as never)}: store turn running for ${Math.round((now - seen.runningSince) / 1000)}s, sidebar row shows done`,
					);
				if (open === "done")
					this.violations.push(
						`(a) chat ${CHAT_IDS.indexOf(id as never)}: store turn running for ${Math.round((now - seen.runningSince) / 1000)}s, open view/Stop/header show done`,
					);
			}
			// (a2) the page already knows the turn runs (its list says so): nothing it was told
			// earlier (a hub "completed", the server list's idle) may show done, with no grace;
			// the open chat is checked the moment it is opened (its own read lands after).
			const pageKnows = this.entries.some(
				(e) => e.id === id && e.complete && e.state === "running",
			);
			if (running && pageKnows && !connection) {
				if (row === "done" && this.open !== id)
					this.violations.push(
						`(a) chat ${CHAT_IDS.indexOf(id as never)}: the page's list says running, sidebar row shows done`,
					);
				if (this.justLanded && this.open === id && open === "done")
					this.violations.push(
						`(a) chat ${CHAT_IDS.indexOf(id as never)}: the page's list says running, a view from elsewhere made the open chat show done`,
					);
				if (this.justSwitched && this.open === id && open === "done")
					this.violations.push(
						`(a) chat ${CHAT_IDS.indexOf(id as never)}: the page's list says running, the chat just opened shows done (hub says ${this.hub.turnStatus(id)})`,
					);
			}
			// (i) a chat that ended while the person was elsewhere is not shown as working when
			// they open it, when the page's list says it ended and the held view is older than a fresh read.
			if (
				this.justSwitched &&
				this.open === id &&
				!connection &&
				this.held.get(id)?.turnStatus === "running" &&
				now - (this.held.get(id)?.heldAt ?? 0) > HELD_VIEW_FRESH_MS &&
				this.entries.some(
					(e) =>
						e.id === id &&
						e.complete &&
						(e.state === "idle" || e.state === "failed"),
				) &&
				this.hub.turnStatus(id) !== "running" &&
				open === "working"
			)
				this.violations.push(
					`(i) chat ${CHAT_IDS.indexOf(id as never)}: ended while away, the page's list says ended, the chat opened shows working from an old held view`,
				);
			// (j) the opposite: the open chat's own read always ends a turn the store ended.
			if (!running && this.justRead === id && open === "working")
				this.violations.push(
					`(j) chat ${CHAT_IDS.indexOf(id as never)}: the store says ${seen.state}, the open chat still shows working after its own read`,
				);
			// (d) once everything is quiet, what is shown equals the store.
			const quiet =
				this.alive &&
				full &&
				now - seen.changedAt >= QUIET_MS &&
				now - this.aliveSince >= QUIET_MS &&
				!this.serverMsgs.some((m) => m.chatId === id);
			if (quiet) {
				const want: Kind = running ? "working" : "done";
				if (row !== want)
					this.violations.push(
						`(d) chat ${CHAT_IDS.indexOf(id as never)}: quiet ${Math.round((now - seen.changedAt) / 1000)}s, store ${seen.state}, sidebar row shows ${row}`,
					);
				if (open && open !== want)
					this.violations.push(
						`(d) chat ${CHAT_IDS.indexOf(id as never)}: quiet, store ${seen.state}, open view shows ${open}`,
					);
			}
			// (f) no working -> done -> working with nothing happening in the store.
			for (const [surface, kind] of [
				[`row:${id}`, row],
				...(open ? [[`open:${id}`, open] as const] : []),
			] as const) {
				// A chat the store does not run has no say here: what elsewhere says of it is news.
				const token = `${seen.gen}:${this.runnerGen}${running ? "" : `:${this.landed}`}`;
				const trace = this.kinds.get(surface) ?? [];
				trace.push({ kind, token, at: now });
				if (trace.length > 3) trace.shift();
				this.kinds.set(surface, trace);
				const [x, y, z] = trace;
				if (
					x &&
					y &&
					z &&
					x.kind === "working" &&
					y.kind === "done" &&
					z.kind === "working" &&
					x.token === y.token &&
					y.token === z.token &&
					seen.changedAt <= x.at - GRACE_MS
				)
					this.violations.push(
						`(f) ${process.env.SIM_DEBUG ? JSON.stringify({ trace, hub: this.hub.turnStatus(id), session: this.session, open: this.open, entries: this.entries.map((e) => [e.id.slice(0, 2), e.state]), serverRows: [...this.serverRows] }) : ""} chat ${CHAT_IDS.indexOf(id as never)} ${surface.split(":")[0]}: working, done, working with no change in the store`,
					);
			}
		}
	}

	/** Invariants about the machine itself, after the clock moved. */
	checkMachine() {
		const now = Date.now();
		for (const id of CHAT_IDS) this.noteStore(id);
		for (const run of this.runs.values()) {
			if (!this.live(run) || run.done || run.stopped) continue;
			if (this.storeState(run.chatId) !== "running") continue;
			// (b) no sign of life for the bound (plus one check and a write) ends the turn.
			if (
				run.tools === 0 &&
				run.holds.length === 0 &&
				now - run.lastSignal >
					LOCAL_TURN_SILENT_MS + LOCAL_TURN_CHECK_MS + 1_000
			)
				this.violations.push(
					`(b) chat ${CHAT_IDS.indexOf(run.chatId as never)}: turn running ${Math.round((now - run.lastSignal) / 60_000)} min with no sign of life, still running in the store`,
				);
		}
		// (e) the queue moves on: a settled chat with a message waiting, runner up, starts it.
		if (this.alive)
			for (const id of CHAT_IDS) {
				const state = this.storeState(id);
				if (
					(state === "idle" || state === "failed") &&
					this.store.queueList(id).length > 0 &&
					now - (this.seen.get(id)?.changedAt ?? now) > 1_000
				)
					this.violations.push(
						`(e) chat ${CHAT_IDS.indexOf(id as never)}: turn ended ${Math.round((now - (this.seen.get(id)?.changedAt ?? now)) / 1000)}s ago, a message waits and nothing starts it`,
					);
			}
	}
}

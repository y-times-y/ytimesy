import { randomUUID } from "node:crypto";
import type { AgentProviderId } from "#/domain/agent-provider";
import type {
	AgentTaskAccess,
	AgentTaskPlacement,
	AgentTaskStatus,
} from "#/domain/agent-task";
import { INTERNAL_EVENT_NAME } from "#/domain/child-task-activity";
import { HELPER_WAIT_ENDED, helperWaitingNote } from "#/domain/helper-wait";
import { QUEUED_MESSAGES_PER_CHAT_LIMIT } from "#/domain/peer-inbox-injection";
import type {
	SubagentBudget,
	SubagentFork,
	SubagentRole,
} from "#/domain/subagent";
import type { AgentSessionRecord } from "../adapters/agent-sessions";

/**
 * Helpers for a chat whose content stays on this computer (docs/local-helpers.md,
 * "Helpers in the app's own store"). The cloud's `agent` and `agent_send` tools
 * talk to a helper store through the edge's `subagent` port; for a chat with no
 * server record this module is that store, in the app: a helper is a chat of the
 * app's own (a parent id and a role, hidden from the chat list), its turn is run
 * by the same local turn pipeline, its report comes back to the lead as a
 * message, and nothing about it reaches the server.
 *
 * It answers the same port operations the edge answers (`subagent`, `helperStep`,
 * the peer inbox, the helper's own session facts), so the tools, their limits,
 * their budgets and their report wording are the cloud's own, unchanged.
 */

/** One helper chat, as the app's store keeps it (sealed there). */
export type LocalHelperRecord = {
	readonly id: string;
	readonly parentId: string;
	readonly rootId: string;
	readonly userId: string;
	readonly projectId: string;
	readonly title: string;
	readonly role: SubagentRole;
	readonly harness: AgentProviderId;
	readonly listedModelId: string | null;
	readonly prompt: string;
	readonly placement: AgentTaskPlacement;
	readonly access: AgentTaskAccess;
	readonly budget: SubagentBudget | null;
	readonly fork: SubagentFork | null;
	/** The chat's workspace on this computer (`computer:<folder>`), once it has one. */
	readonly vm: string | null;
	readonly taskState: AgentTaskStatus;
	readonly turnStatus: AgentSessionRecord["turnStatus"];
	readonly steps: number;
	/** The app was closed while its turn ran: it never restarts by itself, a message resumes it. */
	readonly interrupted?: boolean;
	/**
	 * The helper's final report, kept here from the moment it is filed until its
	 * lead has taken it (a wake turn started with it, a wait took it, the lead read
	 * it mid-turn). It is the durable copy: a relaunch re-delivers what is still set.
	 */
	readonly pendingReport?: {
		readonly outcome: "completed" | "failed";
		readonly summary: string;
		readonly filedAt: string;
	};
	/** Between turns, waiting to be woken: what for ("Waiting for the CI run"). Its lead has no report yet. */
	readonly waitingFor?: string;
	readonly createdAt: string;
	readonly updatedAt: string;
};

/** Where helper records live: the app's store (sealed), or memory in a test. */
export type LocalHelperStorage = {
	put(record: LocalHelperRecord): void;
	get(id: string): LocalHelperRecord | null;
	/** Every helper below a root (the root itself is not a helper). */
	family(rootId: string): readonly LocalHelperRecord[];
	/** Every helper that is not at rest (a turn was running when the app closed). */
	running(): readonly LocalHelperRecord[];
	/** Every helper of every root (a launch looks for reports no lead has taken yet). */
	all?(): readonly LocalHelperRecord[];
};

/** How a lead's wake ended: a turn started or the queue holds it, or it could not be started now. */
export type WakeResult = "started" | "queued" | "declined";

/** What the host knows of a lead chat (a chat the person talks to), from its turn. */
export type LocalHelperRoot = {
	readonly id: string;
	readonly userId: string;
	readonly projectId: string;
	readonly title: string;
	readonly harness: AgentProviderId;
	/** The route the lead runs on (`local/<provider>/<model>`): a helper inherits it. */
	readonly listedModelId: string;
	readonly folder: string | null;
};

export type LocalHelperEnv = {
	readonly storage: LocalHelperStorage;
	/** A chat's transcript so far (the tree reads spend and the latest request from it). */
	readonly items: (chatId: string) => readonly unknown[];
	/** Runs one turn of a helper chat with this text; its end is `turnEnded`. */
	readonly runTurn: (
		helper: LocalHelperRecord,
		text: string,
		options?: { readonly reasoning?: string },
	) => void;
	/** Runs one turn of a lead chat with this text (a report woke it). */
	readonly wakeLead: (
		root: LocalHelperRoot,
		text: string,
		/** Tells the host how the wake ended; until then the reports stay stored. */
		ack: (result: WakeResult) => void,
	) => void;
	/** Tells a chat's running turn to stop, now. */
	readonly stopTurn: (chatId: string) => void;
	/** What wakes a helper up (wake_me). Absent: nothing does here. */
	readonly waits?: HelperWaits;
	readonly now?: () => number;
	readonly randomId?: () => string;
	/** Content-free development trace (ids and counts only). */
	readonly trace?: (event: string, fields?: Record<string, unknown>) => void;
};

/** A helper's own wakes and the commands it asked to be woken by, where the runner keeps them. */
export type HelperWaits = {
	/** Whether a time, or a command that still runs, is going to wake it. */
	readonly pending: (helperId: string) => boolean;
	/** Ends them all: these helpers were stopped, or have reported. */
	readonly end: (helperIds: readonly string[]) => void;
};

/** What a port overlay answers when the op is not its own. */
export const NOT_HELPER_OP = Symbol("not-a-helper-op");

type InboxEntry = {
	readonly id: string;
	readonly text: string;
	/** Waits for the chat's turn to end instead of reaching it mid-turn. */
	readonly afterTurn: boolean;
	/** A helper's report: taking it by a wait removes it. */
	readonly reportOf?: string;
};

type Report = {
	readonly outcome: "completed" | "failed";
	readonly report: string;
};

export const LOCAL_HELPER_OPS: ReadonlySet<string> = new Set([
	"subagent",
	"helperStep",
	"peerInboxRead",
	"peerInboxAccept",
	"sessionAncestors",
	"sessionMetadata",
]);

const iso = (ms: number) => new Date(ms).toISOString();

export class LocalHelperHost {
	private readonly env: LocalHelperEnv;
	private readonly now: () => number;
	private readonly randomId: () => string;
	private readonly roots = new Map<string, LocalHelperRoot>();
	private readonly inbox = new Map<string, InboxEntry[]>();
	private readonly reports = new Map<string, Report>();
	private readonly running = new Set<string>();
	/** Helpers whose report is in a wake still waiting for its answer. */
	private readonly inflight = new Set<string>();
	/** Reports taken this launch (helper id and filing time), even if clearing the stored copy failed. */
	private readonly taken = new Set<string>();
	/** Chats whose running turn was stopped by a person or a lead's Stop. */
	private readonly stopped = new Set<string>();
	/** Helpers that may wait to be woken; null until this launch looked. */
	private parked: Set<string> | null = null;
	/** Chats stopped only to take a message first (interrupt): they go on afterwards. */
	private readonly interrupting = new Set<string>();

	constructor(env: LocalHelperEnv) {
		this.env = env;
		this.now = env.now ?? Date.now;
		this.randomId = env.randomId ?? randomUUID;
	}

	/** A lead's turn started: the host learns what a helper inherits from it. */
	registerRoot(root: LocalHelperRoot) {
		this.roots.set(root.id, root);
		// Reports a closed app left stored are the lead's to read at its turn's end.
		this.restoreReports(root.id);
	}

	/** Puts stored, untaken reports of a lead's helpers back in its inbox (once each). */
	private restoreReports(rootId: string) {
		for (const helper of this.env.storage.family(rootId)) {
			const pending = helper.pendingReport;
			if (!pending || helper.parentId !== rootId) continue;
			const list = this.inbox.get(rootId) ?? [];
			if (this.inflight.has(helper.id)) continue;
			if (this.taken.has(`${helper.id}|${pending.filedAt}`)) continue;
			if (list.some((entry) => entry.reportOf === helper.id)) continue;
			list.push({
				id: this.randomId(),
				text: this.reportText(helper, pending),
				afterTurn: false,
				reportOf: helper.id,
			});
			this.inbox.set(rootId, list);
		}
	}

	/**
	 * At launch: reports stored but never taken (the app closed first) are
	 * delivered to their leads, which are rebuilt from what a helper inherited.
	 */
	recoverPending(): number {
		const all = this.env.storage.all?.() ?? [];
		const leads = new Set<string>();
		for (const helper of all)
			if (helper.pendingReport && !this.env.storage.get(helper.parentId))
				leads.add(helper.parentId);
		for (const leadId of leads) {
			const sample = all.find(
				(helper) => helper.parentId === leadId && helper.pendingReport,
			) as LocalHelperRecord;
			if (!this.roots.has(leadId))
				this.roots.set(leadId, {
					id: leadId,
					userId: sample.userId,
					projectId: sample.projectId,
					title: "ytimesy local chat",
					harness: sample.harness,
					listedModelId: sample.listedModelId ?? "",
					folder: null,
				});
			this.restoreReports(leadId);
			this.drain(leadId);
		}
		return leads.size;
	}

	/** Nothing is stored for a report any more: it was taken, or a Stop dropped it. */
	private clearReport(helperId: string) {
		this.reports.delete(helperId);
		const record = this.env.storage.get(helperId);
		if (record?.pendingReport) {
			this.taken.add(`${helperId}|${record.pendingReport.filedAt}`);
			const { pendingReport: _gone, ...rest } = record;
			this.save(rest as LocalHelperRecord, {});
		}
	}

	/** Forgets a chat's waiting messages; a helper report among them is dropped for good. */
	private dropInbox(chatId: string) {
		for (const entry of this.inbox.get(chatId) ?? [])
			if (entry.reportOf) this.clearReport(entry.reportOf);
		this.inbox.delete(chatId);
	}

	/** A helper report's text to its lead. */
	private reportText(
		helper: LocalHelperRecord,
		report: {
			readonly outcome: "completed" | "failed";
			readonly summary: string;
		},
	) {
		return `Agent ${this.labelOf(helper)} (${helper.role}) ${
			report.outcome === "completed" ? "finished" : "failed"
		}:\n\n${report.summary}`;
	}

	isHelper(chatId: string) {
		return this.env.storage.get(chatId) !== null;
	}

	/** Chats below `chatId`, deepest last. */
	private descendants(chatId: string): LocalHelperRecord[] {
		const root = this.rootOf(chatId);
		const family = this.env.storage.family(root);
		const out: LocalHelperRecord[] = [];
		const walk = (parent: string) => {
			for (const record of family)
				if (record.parentId === parent) {
					out.push(record);
					walk(record.id);
				}
		};
		walk(chatId);
		return out;
	}

	private rootOf(chatId: string): string {
		let current = chatId;
		for (let hops = 0; hops < 32; hops++) {
			const record = this.env.storage.get(current);
			if (!record) return current;
			current = record.parentId;
		}
		return current;
	}

	private save(record: LocalHelperRecord, patch: Partial<LocalHelperRecord>) {
		const next = { ...record, ...patch, updatedAt: iso(this.now()) };
		try {
			this.env.storage.put(next);
		} catch (error) {
			// A failed write must never stop a report on its way to the lead: the
			// in-memory inbox still delivers it, and the retry timer tries again.
			this.env.trace?.("saveFailed", {
				helper: record.id,
				error: error instanceof Error ? error.name : "unknown",
			});
		}
		return next;
	}

	private session(
		record: LocalHelperRecord,
		withItems: boolean,
	): AgentSessionRecord {
		return {
			id: record.id,
			userId: record.userId,
			projectId: record.projectId,
			workspaceId: "",
			harness: record.harness,
			providerRef: record.vm,
			parentSessionId: record.parentId,
			title: record.title,
			briefing: null,
			items: withItems ? this.env.items(record.id) : [],
			listedModelId: record.listedModelId,
			turnStatus: record.turnStatus,
			status: "ready",
			taskPrompt: record.prompt,
			taskState: record.taskState,
			taskPlacement: record.placement,
			taskAccess: record.access,
			taskSummary: null,
			taskReviewState: null,
			taskBranch: null,
			agentRole: record.role,
			agentBudget: record.budget,
			agentFork: record.fork,
			agentSteps: record.steps,
			createdAt: record.createdAt,
			updatedAt: record.updatedAt,
		} as AgentSessionRecord;
	}

	private rootSession(root: LocalHelperRoot, withItems: boolean) {
		const running = this.running.has(root.id);
		return {
			id: root.id,
			userId: root.userId,
			projectId: root.projectId,
			workspaceId: "",
			harness: root.harness,
			providerRef: null,
			parentSessionId: null,
			title: root.title,
			briefing: null,
			items: withItems ? this.env.items(root.id) : [],
			listedModelId: root.listedModelId,
			turnStatus: running ? "running" : "idle",
			status: "ready",
			taskPrompt: null,
			taskState: null,
			taskPlacement: null,
			taskAccess: null,
			taskSummary: null,
			taskReviewState: null,
			taskBranch: null,
			createdAt: iso(this.now()),
			updatedAt: iso(this.now()),
		} as AgentSessionRecord;
	}

	private known(chatId: string, withItems: boolean): AgentSessionRecord | null {
		const helper = this.env.storage.get(chatId);
		if (helper) return this.session(helper, withItems);
		const root = this.roots.get(chatId);
		return root ? this.rootSession(root, withItems) : null;
	}

	private must(chatId: unknown, withItems = false): AgentSessionRecord {
		if (typeof chatId !== "string") throw new Error("A chat id is required.");
		const found = this.known(chatId, withItems);
		if (!found) throw new Error(`No chat ${chatId} here.`);
		return found;
	}

	/** The parents of a chat, nearest first (the root last). */
	ancestorsOf(chatId: string): AgentSessionRecord[] {
		const out: AgentSessionRecord[] = [];
		let current = this.env.storage.get(chatId);
		for (let hops = 0; current && hops < 8; hops++) {
			const parent = this.known(current.parentId, false);
			if (!parent) break;
			out.push(parent);
			current = this.env.storage.get(current.parentId);
		}
		return out;
	}

	// ---- the runner's calls ---------------------------------------------------

	turnStarted(chatId: string) {
		this.running.add(chatId);
		this.stopped.delete(chatId);
		const helper = this.env.storage.get(chatId);
		if (helper)
			this.save(helper, {
				turnStatus: "running",
				taskState: "working",
				waitingFor: undefined,
				interrupted: false,
			});
	}

	/**
	 * A chat's turn ended. A helper files its report with its lead; anything
	 * waiting for the chat (a report, a message) starts its next turn. Nothing
	 * starts after a Stop, and nothing ever restarts a helper by itself.
	 */
	turnEnded(
		chatId: string,
		outcome: {
			readonly stopped: boolean;
			readonly report?: {
				readonly summary: string;
				readonly eventType: "completed" | "failed";
			};
			/** It waits to be woken: nothing is reported, and its lead is not told it finished. */
			readonly waitingFor?: string;
		},
	) {
		this.running.delete(chatId);
		const stopped = outcome.stopped || this.stopped.has(chatId);
		const interrupting = this.interrupting.delete(chatId);
		try {
			const helper = this.env.storage.get(chatId);
			if (helper) {
				const failed = outcome.report?.eventType === "failed";
				const waits = !stopped && outcome.waitingFor;
				this.save(helper, {
					turnStatus: stopped ? "idle" : failed ? "failed" : "completed",
					taskState: stopped
						? "idle"
						: failed
							? "failed"
							: waits
								? "waiting"
								: "done",
					waitingFor: waits || undefined,
				});
				// Its lead has its report: nothing may wake it to report again.
				if (waits) this.parked?.add(helper.id);
				else if (!stopped) this.env.waits?.end([helper.id]);
				if (outcome.report && !stopped && !waits)
					this.fileReport(helper, outcome.report);
			}
		} catch (error) {
			this.env.trace?.("turnEndedFailed", {
				chat: chatId,
				error: error instanceof Error ? error.name : "unknown",
			});
		}
		// Whoever stopped it, what it started stops with it.
		if (stopped) this.stopAll(this.descendants(chatId));
		if (stopped && !interrupting) {
			this.dropInbox(chatId);
			return;
		}
		// Whatever the lead's turn did, what its helpers reported since is read
		// again from the store, then everything waiting is sent.
		if (!this.env.storage.get(chatId)) this.restoreReports(chatId);
		this.env.trace?.("drain", {
			chat: chatId,
			waiting: (this.inbox.get(chatId) ?? []).length,
		});
		this.drain(chatId);
	}

	/** Starts the chat's next turn from what waits for it (its inbox), if it is at rest. */
	private drain(chatId: string) {
		if (this.running.has(chatId)) return;
		const waiting = this.inbox.get(chatId) ?? [];
		if (!waiting.length) return;
		this.inbox.delete(chatId);
		const text = waiting.map((entry) => entry.text).join("\n\n");
		const stored = this.env.storage.get(chatId);
		if (stored) {
			this.running.add(chatId);
			const helper = this.withoutStop(stored);
			// A helper's inbox holds messages, never reports (a helper's helpers report to it:
			// those are stored as well, and cleared when its turn is started with them).
			this.env.runTurn(helper, text);
			for (const entry of waiting)
				if (entry.reportOf) this.clearReport(entry.reportOf);
			return;
		}
		const root = this.roots.get(chatId);
		if (!root) {
			this.inbox.set(chatId, waiting);
			return;
		}
		this.running.add(chatId);
		let acked = false;
		for (const entry of waiting)
			if (entry.reportOf) this.inflight.add(entry.reportOf);
		this.env.wakeLead(root, text, (result) => {
			if (acked) return;
			acked = true;
			for (const entry of waiting)
				if (entry.reportOf) this.inflight.delete(entry.reportOf);
			if (result === "declined") {
				// Nothing took it: it is still stored, and waits in the inbox for the next try.
				this.running.delete(chatId);
				const back = this.inbox.get(chatId) ?? [];
				this.inbox.set(
					chatId,
					[...waiting, ...back].map((entry) => ({
						...entry,
						afterTurn: false,
					})),
				);
				return;
			}
			// A turn started with the text, or the app's queue (sealed) holds it.
			for (const entry of waiting)
				if (entry.reportOf) this.clearReport(entry.reportOf);
			if (result === "queued") this.running.delete(chatId);
		});
	}

	/** A stop ends the turn it was given in: the next one starts without it (enqueueApiTurn does the same). */
	private withoutStop(helper: LocalHelperRecord): LocalHelperRecord {
		if (helper.budget?.stopAtStep === undefined) return helper;
		const { stopAtStep: _stop, ...budget } = helper.budget;
		return this.save(helper, { budget });
	}

	/** Tries again the wakes that could not start (the runner calls it on a timer). */
	retryWakes(): number {
		let tried = 0;
		// A lead at rest: reports still stored (a lost inbox, a failed write) come back first.
		for (const chatId of this.roots.keys())
			if (!this.running.has(chatId)) this.restoreReports(chatId);
		for (const chatId of [...this.inbox.keys()]) {
			if (this.running.has(chatId) || !this.roots.has(chatId)) continue;
			if (!(this.inbox.get(chatId) ?? []).some((entry) => !entry.afterTurn))
				continue;
			tried++;
			this.drain(chatId);
		}
		return tried;
	}

	/** A lead's turn the runner started for a wake: `turnStarted` ran when the runner began it. */
	private fileReport(
		helper: LocalHelperRecord,
		report: {
			readonly summary: string;
			readonly eventType: "completed" | "failed";
		},
	) {
		// Stored first: the report survives a relaunch until the lead has taken it.
		const stored = this.save(this.env.storage.get(helper.id) ?? helper, {
			pendingReport: {
				outcome: report.eventType,
				summary: report.summary,
				filedAt: iso(this.now()),
			},
		});
		const text = this.reportText(stored, {
			outcome: report.eventType,
			summary: report.summary,
		});
		this.reports.set(helper.id, {
			outcome: report.eventType,
			report: report.summary,
		});
		const list = this.inbox.get(helper.parentId) ?? [];
		list.push({
			id: this.randomId(),
			text,
			afterTurn: false,
			reportOf: helper.id,
		});
		this.inbox.set(helper.parentId, list);
		// A lead at rest wakes at once; a running one reads it at its next step
		// (harness route) or when its turn ends (Claude Code route).
		this.drain(helper.parentId);
	}

	private labelOf(helper: LocalHelperRecord): string {
		const siblings = this.env.storage
			.family(helper.rootId)
			.filter((entry) => entry.parentId === helper.parentId)
			.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
		const index = siblings.findIndex((entry) => entry.id === helper.id) + 1;
		const parent = this.env.storage.get(helper.parentId);
		const parentLabel: string = parent ? `${this.labelOf(parent)}.` : "";
		return `${parentLabel}${index || 1}`;
	}

	/** The person stopped this chat: its helpers stop with it, and nothing they say wakes it. */
	stopTree(chatId: string) {
		this.dropInbox(chatId);
		this.stopped.add(chatId);
		this.stopAll(this.descendants(chatId));
	}

	/** Whether it runs or waits to be woken, it is at rest from now on. */
	private stopAll(helpers: readonly LocalHelperRecord[]) {
		for (const helper of helpers) {
			this.stopped.add(helper.id);
			this.dropInbox(helper.id);
			if (this.running.has(helper.id)) this.env.stopTurn(helper.id);
			else if (
				helper.turnStatus === "running" ||
				helper.taskState === "waiting"
			)
				this.save(helper, {
					turnStatus: "idle",
					taskState: "idle",
					waitingFor: undefined,
				});
		}
		if (helpers.length) this.env.waits?.end(helpers.map((helper) => helper.id));
	}

	/**
	 * What a helper asked to be woken for happened: its next turn starts with it,
	 * or a running one reads it. False when it was stopped meanwhile or is gone.
	 */
	wake(helperId: string, text: string): boolean {
		const helper = this.env.storage.get(helperId);
		if (!helper || !this.mayBeWoken(helper)) return false;
		this.push(helperId, text, false);
		this.drain(helperId);
		return true;
	}

	/** Stopped, interrupted or already told to report: only a message resumes it. */
	private mayBeWoken(helper: LocalHelperRecord) {
		return (
			helper.taskState !== "idle" &&
			!helper.interrupted &&
			helper.budget?.stopAtStep === undefined
		);
	}

	/** Helpers at rest that wait to be woken (a launch watches them again). */
	waiting(): readonly LocalHelperRecord[] {
		// The records are sealed: all of them are opened once a launch, not at every look.
		this.parked ??= new Set(
			(this.env.storage.all?.() ?? []).map((helper) => helper.id),
		);
		const waiting: LocalHelperRecord[] = [];
		for (const id of this.parked) {
			const helper = this.env.storage.get(id);
			if (helper?.taskState !== "waiting") this.parked.delete(id);
			else if (!this.running.has(id)) waiting.push(helper);
		}
		return waiting;
	}

	/** Whether a helper whose turn ends now goes on by itself: a wake's message waits for it. */
	hasUnreadWake(helperId: string) {
		return (this.inbox.get(helperId) ?? []).some((entry) =>
			entry.text.includes(`${INTERNAL_EVENT_NAME}wake:`),
		);
	}

	/** Waiting helpers nothing wakes any more finish with what they have, so their leads get a report. */
	releaseStranded(): number {
		const stranded = this.waiting().filter(
			(helper) =>
				!this.hasWaiting(helper.id) && !this.env.waits?.pending(helper.id),
		);
		for (const helper of stranded) {
			this.push(helper.id, HELPER_WAIT_ENDED, false);
			this.drain(helper.id);
		}
		return stranded.length;
	}

	/**
	 * The person stopped one helper (its Stop in the agent panel): it and what it
	 * started stop; its lead and its siblings go on. False for a chat that is not a helper.
	 */
	stopHelper(helperId: string): boolean {
		const record = this.env.storage.get(helperId);
		if (!record) return false;
		this.stopAll([record, ...this.descendants(helperId)]);
		return true;
	}

	/** At launch: a helper whose turn the last launch was running is marked, never restarted. */
	markInterrupted() {
		let marked = 0;
		for (const helper of this.env.storage.running()) {
			this.save(helper, {
				turnStatus: "idle",
				taskState: "idle",
				interrupted: true,
			});
			this.env.waits?.end([helper.id]);
			marked++;
		}
		return marked;
	}

	hasWaiting(chatId: string) {
		return (this.inbox.get(chatId) ?? []).length > 0;
	}

	// ---- the ports the tools and the turn read ---------------------------------

	/**
	 * The overlay for one chat's turn: the helper-store ops answered here,
	 * `NOT_HELPER_OP` for any other. `next` is the session's own answer, for
	 * the ops a lead gets from the edge or the standalone ports first.
	 */
	portsFor(chatId: string) {
		return async (
			op: string,
			args: unknown,
			next: () => Promise<unknown>,
		): Promise<unknown> => {
			switch (op) {
				case "subagent": {
					const call = args as { dep: string; args: unknown[] };
					return this.subagent(chatId, call.dep, call.args ?? []);
				}
				case "helperStep":
					return this.helperStep(chatId, (args as { op: string }).op);
				case "peerInboxRead":
					return (this.inbox.get(chatId) ?? [])
						.filter((entry) => !entry.afterTurn)
						.map((entry) => ({
							id: entry.id,
							message: entry.text,
							queued_send: null,
						}));
				case "peerInboxAccept": {
					const ids = new Set((args as { ids: string[] }).ids);
					const list = this.inbox.get(chatId) ?? [];
					// The lead has read them: only now is a report no longer stored.
					for (const entry of list)
						if (ids.has(entry.id) && entry.reportOf)
							this.clearReport(entry.reportOf);
					this.inbox.set(
						chatId,
						list.filter((entry) => !ids.has(entry.id)),
					);
					return null;
				}
				case "sessionAncestors":
					return this.ancestorsOf(chatId);
				case "sessionMetadata": {
					const helper = this.env.storage.get(chatId);
					if (helper) return this.session(helper, false);
					// A lead: the session's own answer, with the route a helper inherits.
					const base = (await next()) as Record<string, unknown> | null;
					const root = this.roots.get(chatId);
					return base && root
						? {
								...base,
								listedModelId: base.listedModelId ?? root.listedModelId,
							}
						: base;
				}
				default:
					return NOT_HELPER_OP;
			}
		};
	}

	private async helperStep(chatId: string, op: string) {
		const helper = this.env.storage.get(chatId);
		if (!helper) throw new Error("This chat is not a helper.");
		if (op === "record") {
			const next = this.save(helper, { steps: helper.steps + 1 });
			return { steps: next.steps, budget: next.budget };
		}
		return this.descendants(chatId).map((entry) => ({
			id: entry.id,
			listedModelId: entry.listedModelId,
			usageItems: this.env
				.items(entry.id)
				.filter(
					(item) =>
						(item as { apiUsage?: unknown }).apiUsage !== undefined ||
						(item as { contextUsage?: unknown }).contextUsage !== undefined,
				),
		}));
	}

	/** The cloud's `subagent` port operations, answered from the app's store. */
	async subagent(
		_chatId: string,
		dep: string,
		args: readonly unknown[],
	): Promise<unknown> {
		const storage = this.env.storage;
		switch (dep) {
			case "ancestors":
				return this.ancestorsOf(this.must(args[1]).id);
			case "tree": {
				const rootId = this.must(args[1]).id;
				const root = this.known(rootId, true);
				const below =
					this.rootOf(rootId) === rootId
						? storage.family(rootId)
						: this.descendants(rootId);
				return [
					...(root ? [root] : []),
					...below.map((record) => this.session(record, true)),
				];
			}
			case "itemsOfKinds": {
				const kinds = new Set(args[2] as string[]);
				return this.env
					.items(this.must(args[1]).id)
					.filter((item) => kinds.has((item as { kind?: string }).kind ?? ""));
			}
			case "openTask": {
				const input = args[0] as {
					userId: string;
					projectId: string;
					parentSessionId: string;
					title: string;
					harness: AgentProviderId;
					modelId: string;
					prompt: string;
					placement?: AgentTaskPlacement;
					access?: AgentTaskAccess;
				};
				const parent = this.must(input.parentSessionId);
				const at = iso(this.now());
				const record: LocalHelperRecord = {
					id: this.randomId(),
					parentId: parent.id,
					rootId: this.rootOf(parent.id),
					userId: input.userId,
					projectId: input.projectId,
					title: input.title,
					role: "researcher",
					harness: input.harness,
					listedModelId: input.modelId,
					prompt: input.prompt,
					placement: input.placement ?? "shared",
					access: input.access ?? "read_write",
					budget: null,
					fork: null,
					vm: null,
					taskState: "draft",
					turnStatus: "idle",
					steps: 0,
					createdAt: at,
					updatedAt: at,
				};
				storage.put(record);
				return this.session(record, false);
			}
			case "saveSpec": {
				const record = this.helper(args[1]);
				const spec = args[2] as { role: SubagentRole; budget: SubagentBudget };
				this.save(record, { role: spec.role, budget: spec.budget });
				return null;
			}
			case "saveProviderRef": {
				this.save(this.helper(args[0]), { vm: String(args[1]) });
				return null;
			}
			case "mergeFork": {
				const record = this.helper(args[0]);
				this.save(record, {
					fork: {
						...(record.fork ?? {}),
						...(args[1] as Partial<SubagentFork>),
					} as SubagentFork,
				});
				return null;
			}
			case "start": {
				const record = this.helper(args[1]);
				const options = args[2] as { reasoning?: string } | null | undefined;
				const started = this.save(record, {
					taskState: "working",
					turnStatus: "running",
				});
				this.running.add(started.id);
				this.stopped.delete(started.id);
				this.env.runTurn(started, started.prompt, {
					...(options?.reasoning ? { reasoning: options.reasoning } : {}),
				});
				return null;
			}
			case "routes":
				return [];
			case "modelChoices":
				return [];
			case "markFailed":
				this.save(this.helper(args[0]), {
					taskState: "failed",
					turnStatus: "failed",
				});
				return null;
			case "releaseStart": {
				const record = storage.get(String(args[2]));
				if (!record || this.running.has(record.id)) return false;
				this.save(record, { taskState: "draft", turnStatus: "idle" });
				return true;
			}
			case "takeReport": {
				const id = String(args[0]);
				const stored = storage.get(id)?.pendingReport;
				const report =
					this.reports.get(id) ??
					(stored
						? { outcome: stored.outcome, report: stored.summary }
						: undefined);
				const waitingFor = storage.get(id)?.waitingFor;
				if (!report)
					return waitingFor && !this.running.has(id)
						? { outcome: "waiting", report: helperWaitingNote(waitingFor) }
						: null;
				this.clearReport(id);
				// The wait took it: it is not delivered again as a message.
				const record = storage.get(id);
				if (record) {
					const list = this.inbox.get(record.parentId) ?? [];
					this.inbox.set(
						record.parentId,
						list.filter((entry) => entry.reportOf !== id),
					);
				}
				return { outcome: report.outcome, report: report.report };
			}
			case "message": {
				const recipient = this.must(args[1]);
				this.push(recipient.id, String(args[2]), false);
				// A message to an agent at rest starts its next turn.
				this.drain(recipient.id);
				return null;
			}
			case "queueAfterTurn": {
				const recipient = this.must(args[1]);
				if (!this.running.has(recipient.id)) return "idle";
				const waiting = (this.inbox.get(recipient.id) ?? []).filter(
					(entry) => entry.afterTurn,
				);
				if (waiting.length >= QUEUED_MESSAGES_PER_CHAT_LIMIT) return "full";
				this.push(recipient.id, String(args[2]), true);
				return "queued";
			}
			case "interrupt": {
				const recipient = this.must(args[2]);
				const list = this.inbox.get(recipient.id) ?? [];
				list.unshift({
					id: this.randomId(),
					text: String(args[3]),
					afterTurn: true,
				});
				this.inbox.set(recipient.id, list);
				if (this.running.has(recipient.id)) {
					this.interrupting.add(recipient.id);
					this.env.stopTurn(recipient.id);
				} else this.drain(recipient.id);
				return null;
			}
			case "stop": {
				const record = this.helper(args[0]);
				const options = (args[1] ?? {}) as { now?: boolean };
				const budget = record.budget ?? { steps: 0, minutes: 0, tokens: 0 };
				// Wraps up in a few steps; with `now`, on its next one.
				this.save(record, {
					budget: {
						...budget,
						stopAtStep: record.steps + (options.now ? 0 : 3),
					},
				});
				this.env.waits?.end([record.id]);
				return null;
			}
			case "usageWindowsOpen":
				return null;
			default:
				throw new Error(`subagent.${dep} is unavailable here`);
		}
	}

	private push(chatId: string, text: string, afterTurn: boolean) {
		const list = this.inbox.get(chatId) ?? [];
		list.push({ id: this.randomId(), text, afterTurn });
		this.inbox.set(chatId, list);
	}

	private helper(id: unknown): LocalHelperRecord {
		const record = typeof id === "string" ? this.env.storage.get(id) : null;
		if (!record) throw new Error(`No helper ${String(id)} here.`);
		return record;
	}
}

/** Helpers kept in memory: the host's tests, and a store that is not there. */
export function memoryHelperStorage(): LocalHelperStorage {
	const records = new Map<string, LocalHelperRecord>();
	return {
		put: (record) => void records.set(record.id, record),
		get: (id) => records.get(id) ?? null,
		family: (rootId) =>
			[...records.values()].filter((record) => record.rootId === rootId),
		running: () =>
			[...records.values()].filter((record) => record.turnStatus === "running"),
		all: () => [...records.values()],
	};
}

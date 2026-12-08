import { randomUUID } from "node:crypto";
import type { AgentProviderId } from "#/domain/agent-provider";
import type {
	AgentTaskAccess,
	AgentTaskPlacement,
	AgentTaskStatus,
} from "#/domain/agent-task";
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
};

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
	readonly wakeLead: (root: LocalHelperRoot, text: string) => void;
	/** Tells a chat's running turn to stop, now. */
	readonly stopTurn: (chatId: string) => void;
	readonly now?: () => number;
	readonly randomId?: () => string;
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
	/** Chats whose running turn was stopped by a person or a lead's Stop. */
	private readonly stopped = new Set<string>();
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
		this.env.storage.put(next);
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
		},
	) {
		this.running.delete(chatId);
		const stopped = outcome.stopped || this.stopped.has(chatId);
		const interrupting = this.interrupting.delete(chatId);
		const helper = this.env.storage.get(chatId);
		if (helper) {
			const failed = outcome.report?.eventType === "failed";
			this.save(helper, {
				turnStatus: stopped ? "idle" : failed ? "failed" : "completed",
				taskState: stopped ? "idle" : failed ? "failed" : "done",
			});
			if (outcome.report && !stopped) this.fileReport(helper, outcome.report);
		}
		if (stopped && !interrupting) {
			this.inbox.delete(chatId);
			return;
		}
		this.drain(chatId);
	}

	/** Starts the chat's next turn from what waits for it (its inbox), if it is at rest. */
	private drain(chatId: string) {
		if (this.running.has(chatId)) return;
		const waiting = this.inbox.get(chatId) ?? [];
		if (!waiting.length) return;
		this.inbox.delete(chatId);
		const text = waiting.map((entry) => entry.text).join("\n\n");
		const helper = this.env.storage.get(chatId);
		if (helper) {
			this.running.add(chatId);
			this.env.runTurn(helper, text);
			return;
		}
		const root = this.roots.get(chatId);
		if (root) {
			this.running.add(chatId);
			this.env.wakeLead(root, text);
		}
	}

	/** A lead's turn the runner started for a wake: `turnStarted` ran when the runner began it. */
	private fileReport(
		helper: LocalHelperRecord,
		report: {
			readonly summary: string;
			readonly eventType: "completed" | "failed";
		},
	) {
		const label = this.labelOf(helper);
		const text = `Agent ${label} (${helper.role}) ${
			report.eventType === "completed" ? "finished" : "failed"
		}:\n\n${report.summary}`;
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
		this.inbox.delete(chatId);
		this.stopped.add(chatId);
		for (const helper of this.descendants(chatId)) {
			this.stopped.add(helper.id);
			this.inbox.delete(helper.id);
			if (this.running.has(helper.id)) this.env.stopTurn(helper.id);
			else if (helper.turnStatus === "running")
				this.save(helper, { turnStatus: "idle", taskState: "idle" });
		}
	}

	/**
	 * The person stopped one helper (its Stop in the agent panel): it and what it
	 * started stop; its lead and its siblings go on. False for a chat that is not a helper.
	 */
	stopHelper(helperId: string): boolean {
		const record = this.env.storage.get(helperId);
		if (!record) return false;
		this.inbox.delete(helperId);
		for (const helper of [record, ...this.descendants(helperId)]) {
			this.stopped.add(helper.id);
			this.inbox.delete(helper.id);
			if (this.running.has(helper.id)) this.env.stopTurn(helper.id);
			else if (helper.turnStatus === "running")
				this.save(helper, { turnStatus: "idle", taskState: "idle" });
		}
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
			marked++;
		}
		return marked;
	}

	/** A woken lead could not start (a turn runs): its text waits for that turn's end. */
	hold(chatId: string, text: string) {
		this.running.delete(chatId);
		this.push(chatId, text, true);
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
				const report = this.reports.get(id);
				if (!report) return null;
				this.reports.delete(id);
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
	};
}

import { THIS_COMPUTER_ID } from "#/domain/local-chat-reads";
import { parseLocalRouteId } from "#/domain/local-route";
import type { ProjectYMode } from "#/domain/project-y-mode";
import type { SuperAgent } from "#/domain/super-agents";
import type { YSquaredPortDep } from "#/domain/turn-box-protocol";
import { TurnBoxPortForbidden } from "#/domain/turn-box-protocol";
import type { SendDelivery } from "#/domain/y-squared";
import type { CrewRow } from "#/domain/y-squared-crew";
import type { ThreadModelChoices } from "#/domain/y-squared-models";

/**
 * The computer Y² of a project of this computer (docs/design/local-only-chats.md,
 * phase 4): the Super agent's tools read the app's own store, through the same
 * `ySquared` port a box reaches the edge with, answered here. Nothing reaches
 * the server: the threads, their words and their state are the computer's.
 *
 * It lists the computer's own models and starts, messages and retries the
 * project's threads through the computer's own send path (`send`, the app's
 * queue), on a model the computer runs. What it cannot do yet, and says so
 * when a tool asks: stop or archive another thread, and schedule a wake (the
 * page's Stop runs in the app window); a tool that reaches one gets a short
 * reason it can tell the person.
 */

/** One thread of the project, as the store holds it (the app fills it; nothing here reads a database). */
export type LocalThread = {
	readonly id: string;
	readonly title: string;
	/** The chat's run state: idle, running, failed. */
	readonly state: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly folder?: string | null;
	readonly branch?: string | null;
	/** The route of its last turn, when it has run here. */
	readonly modelId?: string | null;
	/** What the person last asked it (cut), and what it last answered (cut). */
	readonly lastRequest?: string | null;
	readonly lastReply?: string | null;
	readonly itemCount?: number;
	/** Set for a helper chat: the chat it works for, and its role (never listed as a thread). */
	readonly parentId?: string | null;
	readonly role?: string | null;
};

/** What the Y² of one project reads: the threads of the project on this computer, never the Y² itself. */
export type LocalYSquaredSource = {
	readonly projectId: string;
	readonly projectName: string;
	/** The Y²'s own chat id. */
	readonly y2ChatId: string;
	/** The project's Super agents on this computer, the primary first (absent in an older app). */
	superAgents?(): readonly SuperAgent[];
	threads(): readonly LocalThread[];
	thread(chatId: string): LocalThread | null;
	/**
	 * The models this computer can run now (y-squared-local.ts,
	 * computerThreadChoices), with the reason when there are none. Absent (an
	 * older app): none to choose from.
	 */
	models?(): ThreadModelChoices;
	/** The Y²'s own route (`local/<provider>/<model>`), what a thread it starts takes by default. */
	ownModelId?(): string | null;
	/**
	 * Sends a message through the computer's own send path: into a thread of
	 * the project (`chatId`), or into a new one in the project's folder (null).
	 * Absent: the Y² cannot send (LOCAL_Y_SQUARED_UNAVAILABLE).
	 */
	send?(request: {
		readonly chatId: string | null;
		readonly text: string;
		readonly modelId: string;
		/** A steer: the thread's running turn takes it at its next step. */
		readonly released?: true;
	}): Promise<LocalYSquaredSent>;
	/**
	 * Stops the thread's running turn as the person's Stop here does (its helpers
	 * too; what waits stays) and resolves once it is over. "not-here" when this app
	 * does not run that turn. Absent (an older app): LOCAL_Y_SQUARED_UNAVAILABLE.
	 */
	stop?(chatId: string): Promise<true | "not-here">;
};

/** What a send did: started now, queued behind the thread's running turn, or refused with a reason. */
export type LocalYSquaredSent = {
	readonly turnStatus: "running" | "queued" | "failed";
	readonly sessionId: string | null;
	readonly failed?: string;
	readonly delivery?: SendDelivery;
};

export const LOCAL_Y_SQUARED_UNAVAILABLE =
	"The Super agent on this computer cannot archive threads or schedule wake-ups yet (and an app older than this one cannot start, message or stop them either). Tell the person, and say they can do it themselves in the thread.";

const LOCAL_THREAD_NOT_STOPPED =
	"The thread's turn could not be stopped from here, and nothing was sent. Tell the person they can stop it in the thread.";

const iso = (at: number) => new Date(at).toISOString();

/** The project's mode as a turn reads it for the Y²'s own chat: it is the project's computer Y². */
export function localProjectYMode(source: LocalYSquaredSource): ProjectYMode {
	return {
		enabled: true,
		ySquaredId: null,
		computers: [{ id: source.y2ChatId, deviceId: THIS_COMPUTER_ID }],
	};
}

function sidebarRow(thread: LocalThread) {
	const running = thread.state === "running";
	return {
		id: thread.id,
		title: thread.title,
		turnStatus: running
			? "running"
			: thread.state === "failed"
				? "failed"
				: "completed",
		updatedAt: iso(thread.updatedAt),
		createdAt: iso(thread.createdAt),
		...(running ? { workingSince: iso(thread.updatedAt) } : {}),
		waitingOn: thread.state === "failed" ? "failed" : null,
		executionPlace: "device" as const,
		deviceId: THIS_COMPUTER_ID,
		listedModelId: thread.modelId ?? null,
		workingBranch: thread.branch ?? null,
		unused: false,
	};
}

function metadataOf(
	source: LocalYSquaredSource,
	userId: string,
	thread: LocalThread,
) {
	return {
		id: thread.id,
		userId,
		projectId: source.projectId,
		workspaceId: null,
		harness: "api",
		providerRef: null,
		parentSessionId: thread.parentId ?? null,
		...(thread.role ? { agentRole: thread.role } : {}),
		title: thread.title,
		briefing: null,
		items: [],
		listedModelId: thread.modelId ?? null,
		turnStatus:
			thread.state === "running"
				? "running"
				: thread.state === "failed"
					? "failed"
					: "completed",
		status: "ready",
		executionPlace: "device",
		taskPrompt: null,
		taskState: null,
		taskPlacement: null,
		taskAccess: null,
		taskSummary: null,
		taskReviewState: null,
		taskBranch: null,
		createdAt: iso(thread.createdAt),
		updatedAt: iso(thread.updatedAt),
	};
}

function crewRow(thread: LocalThread): CrewRow {
	const working = thread.state === "running";
	return {
		sessionId: thread.id,
		title: thread.title,
		state: working
			? "working"
			: thread.state === "failed"
				? "failed"
				: "finished",
		waitingOn: thread.state === "failed" ? "failed" : null,
		prUrl: null,
		lastReply: thread.lastReply ?? null,
		lastRequest: thread.lastRequest ?? null,
		updatedAt: thread.updatedAt,
		createdAt: thread.createdAt,
		lastActiveAt: thread.updatedAt,
		workingSince: working ? thread.updatedAt : null,
	};
}

function text(value: unknown, dep: string) {
	if (typeof value !== "string" || !value || value.length > 128)
		throw new TurnBoxPortForbidden(`y2:${dep}`);
	return value;
}

/**
 * Answers the `ySquared` port's operations from the store. `args` are what the
 * Y² tools pass (the box's wire shape: `dep(userId, ...)`); a thread named must
 * be one of this project's, never the Y² itself.
 */
export function localYSquaredPort(
	source: LocalYSquaredSource,
	userId: string,
): (dep: YSquaredPortDep, args: readonly unknown[]) => Promise<unknown> {
	const own = (value: unknown, dep: string) => {
		const id = text(value, dep);
		const thread = id === source.y2ChatId ? null : source.thread(id);
		if (!thread) throw new TurnBoxPortForbidden(`y2:${dep}:thread`);
		return thread;
	};
	return async (dep, args) => {
		switch (dep) {
			case "list":
				return source.threads().map(sidebarRow);
			case "metadata": {
				const id = text(args[1], dep);
				if (id === source.y2ChatId)
					return metadataOf(source, userId, {
						id,
						title: source.projectName,
						state: "idle",
						createdAt: 0,
						updatedAt: 0,
					});
				const thread = source.thread(id);
				return thread ? metadataOf(source, userId, thread) : null;
			}
			case "outcome": {
				const thread = own(args[1], dep);
				return thread.lastReply
					? {
							items: [
								{
									kind: "agentMessage",
									text: thread.lastReply,
									phase: "final",
								},
							],
							canvases: [],
						}
					: { items: [], canvases: [] };
			}
			case "canvas":
			case "download":
			case "prOpen":
				return null;
			case "crewList":
				return { rows: source.threads().map(crewRow), reconciled: true };
			case "crewThread": {
				const thread = source.thread(text(args[0], dep));
				return thread ? crewRow(thread) : null;
			}
			case "crewReconcile":
			case "crewNoteY2Sent":
			case "logDecisions":
				return undefined;
			case "models":
				// The computer's own models (an older app: none to pick from).
				return (
					source.models?.() ?? { enabled: false, failover: false, models: [] }
				);
			case "setModel":
				return { found: false, lineWritten: false };
			case "place":
				return { place: "device", deviceId: THIS_COMPUTER_ID };
			case "deviceChats": {
				const known = new Set(source.threads().map((thread) => thread.id));
				const ids = Array.isArray(args[1]) ? (args[1] as unknown[]) : [];
				return ids.filter(
					(id): id is string => typeof id === "string" && known.has(id),
				);
			}
			case "isYSquared":
				return (
					args[1] === source.y2ChatId ||
					(source.superAgents?.() ?? []).some((agent) => agent.id === args[1])
				);
			case "superAgents":
				return source.superAgents?.() ?? [];
			case "claimThread":
				return null;
			case "threadExtras": {
				const ids = Array.isArray(args[2]) ? (args[2] as unknown[]) : [];
				return ids.flatMap((id) => {
					const thread = typeof id === "string" ? source.thread(id) : null;
					return thread
						? [
								{
									id: thread.id,
									lastUserAt: thread.lastRequest ? thread.updatedAt : null,
									unpushed: false,
									pendingPush: false,
									prUrl: null,
									mayHaveChanged: false,
									itemCount: thread.itemCount ?? 0,
									workspaceAlive: false,
									modelId: thread.modelId ?? null,
									areas: [],
									updatedAt: thread.updatedAt,
								},
							]
						: [];
				});
			}
			case "send": {
				if (!source.send) throw new Error(LOCAL_Y_SQUARED_UNAVAILABLE);
				const scope = (args[0] ?? {}) as Record<string, unknown>;
				const input = (args[1] ?? {}) as Record<string, unknown>;
				const target =
					scope.createNew === true ? null : own(scope.sessionId, dep);
				const modelId = typeof input.modelId === "string" ? input.modelId : "";
				const body = typeof input.text === "string" ? input.text : "";
				if (!body || body.length > 100_000)
					throw new TurnBoxPortForbidden("y2:send:text");
				// Only a model of this computer, and for a new thread one it offers now.
				if (!parseLocalRouteId(modelId))
					throw new TurnBoxPortForbidden("y2:send:model");
				if (
					!target &&
					!(source.models?.().models ?? []).some(
						(model) => model.id === modelId && model.usable,
					)
				)
					throw new TurnBoxPortForbidden("y2:send:model");
				return source.send({
					chatId: target?.id ?? null,
					text: body,
					modelId,
					...(target && input.released === true ? { released: true } : {}),
				});
			}
			case "stop": {
				if (!source.stop) throw new Error(LOCAL_Y_SQUARED_UNAVAILABLE);
				const scope = (args[0] ?? {}) as Record<string, unknown>;
				const thread = own(scope.sessionId, dep);
				// It may have ended by itself since the tool looked: nothing to stop then.
				if (
					(await source.stop(thread.id)) === "not-here" &&
					source.thread(thread.id)?.state === "running"
				)
					throw new Error(LOCAL_THREAD_NOT_STOPPED);
				return null;
			}
			case "archive":
			case "crewSchedule":
				throw new Error(LOCAL_Y_SQUARED_UNAVAILABLE);
			default:
				throw new TurnBoxPortForbidden(`y2:${String(dep)}`);
		}
	};
}

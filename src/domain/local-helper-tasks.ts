import type { AgentProviderId } from "./agent-provider";
import type { AgentTaskStatus } from "./agent-task";
import type { AgentTaskActivity } from "./child-task-activity";
import type { LocalHelperListEntry } from "./local-chat-reads";
import type { SessionItem, SessionTurnStatus } from "./session-item";
import { isSubagentRole, type SubagentRole } from "./subagent";
import { NO_SPEND } from "./subagent-usage";

const INTERRUPTED_LINE = "Interrupted when ytimesy closed.";

function taskStatus(state: string): AgentTaskStatus {
	if (
		state === "done" ||
		state === "failed" ||
		state === "waiting" ||
		state === "idle" ||
		state === "draft"
	)
		return state;
	return "working";
}

/**
 * A chat's helpers on this computer, as the agent panel's tasks (the cloud's
 * panel reads the same shape from the server). They come from the app's own
 * store: the list names them, a page read gives each one's transcript. Nothing
 * here asks a server.
 */
export function localHelperTasks(input: {
	readonly rootId: string;
	readonly helpers: readonly LocalHelperListEntry[];
	readonly pages: ReadonlyMap<
		string,
		{
			readonly items: readonly SessionItem[];
			readonly turnStatus: SessionTurnStatus;
		}
	>;
	readonly harnessId: AgentProviderId;
}): AgentTaskActivity[] {
	const own = input.helpers
		.filter((helper) => helper.rootId === input.rootId)
		.sort((a, b) => a.updatedAt - b.updatedAt);
	const parents = new Map(own.map((helper) => [helper.id, helper.parentId]));
	const depthOf = (id: string): number => {
		let depth = 0;
		let at: string | undefined = id;
		while (at && at !== input.rootId && depth < 16) {
			depth++;
			at = parents.get(at);
		}
		return Math.max(depth, 1);
	};
	return own.map((helper) => {
		const role: SubagentRole = isSubagentRole(helper.role)
			? helper.role
			: "researcher";
		const writer = role === "writer";
		const page = input.pages.get(helper.id);
		const status: AgentTaskStatus = helper.interrupted
			? "failed"
			: taskStatus(helper.taskState);
		const at = new Date(helper.updatedAt).toISOString();
		return {
			id: helper.id,
			parentSessionId: helper.parentId,
			title: helper.title,
			label: helper.title,
			depth: depthOf(helper.id),
			status,
			prompt: "",
			placement: writer ? "fresh" : "shared",
			access: writer ? "read_write" : "read_only",
			summary: helper.interrupted
				? INTERRUPTED_LINE
				: (helper.waitingFor ?? null),
			harnessId: input.harnessId,
			listedModelId: helper.modelId ?? null,
			createdAt: at,
			updatedAt: at,
			local: true,
			items: page?.items ?? [],
			turnStatus:
				page?.turnStatus ?? (status === "working" ? "running" : "completed"),
			subagent: {
				role,
				vm: writer ? "fork" : "shared",
				steps: 0,
				minutes: 0,
				budget: null,
				...(helper.reasoning ? { reasoning: helper.reasoning } : {}),
				spend: NO_SPEND,
				subtree: NO_SPEND,
			},
		};
	});
}

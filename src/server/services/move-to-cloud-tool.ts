import { type ToolSet, tool } from "ai";
import {
	MOVE_KEYS_LINE,
	MOVE_REQUESTED_NOTE,
	MOVE_TO_CLOUD_TOOL,
	type MovePlanView,
	type MoveToCloudInput,
	moveToCloudInput,
	STILL_RUNNING_NOTE,
} from "#/domain/move-to-cloud";

/** What moving the chat does on this computer; the device side implements it. */
export type MoveToCloudPorts = {
	/** Looks at the workspace and saves a plan under `turnId`; nothing is sent. */
	plan(turnId: string): Promise<MovePlanView>;
	/** Sends and flips the chat's place. Throws a message the agent can act on. */
	move(
		request: Omit<MoveToCloudInput, "action"> & { turnId: string },
	): Promise<{
		readonly moved: true;
		readonly branch: string;
		readonly historyItems: number;
		readonly files: number;
		readonly secrets: number;
		readonly secretsFailed?: readonly string[];
		/** Commands the chat left running on the computer (labels). */
		readonly stillRunningHere?: readonly string[];
	}>;
};

/**
 * The move tool a turn on a computer offers: the one rule for every kind of
 * chat there (our own agent's turn and Claude Code's), so none of them gets
 * a weaker or a missing one. Only a person's own root chat moves; a helper
 * never does.
 */
export function chatMoveTools(input: {
	readonly rootChat: boolean;
	readonly turnId: string;
	readonly ports: MoveToCloudPorts | undefined;
}): ToolSet {
	return input.rootChat && input.ports
		? moveToCloudTools({ turnId: input.turnId, ports: input.ports })
		: {};
}

/**
 * Moves this chat from the computer to the cloud when the user asks for it in
 * the chat. Two calls: `plan` (nothing leaves the computer), then, after the
 * user answered in the chat, `move`. The computer refuses a move unless the
 * newest message in the turn is the user's own, after the plan, and the person
 * accepted a native dialog there; the model cannot skip either.
 */
export function moveToCloudTools(input: {
	turnId: string;
	ports: MoveToCloudPorts;
}): ToolSet {
	return {
		[MOVE_TO_CLOUD_TOOL]: tool({
			description:
				"Move this chat from the user's computer to ytimesy's cloud when they ask for it. The chat keeps its id, history and project. Step 1, action plan: nothing is sent; it returns the branch and repository, the untracked files that may go, the secret NAMES (never values) and how many messages would reach the server. Show that to the user in plain words and ask whether to go ahead, which files and secrets to include, and a repository name when the folder has none (it is created private on their GitHub login). Then end your turn. Step 2, after the user's own reply, action move with the planId and only what they approved; a helper's report or any message that is not theirs does not count. Their computer then shows its own confirmation dialog listing the repository, branch, files and secret names, and nothing is sent unless they accept it there (the plan is dropped if they decline; do not ask again unless they do). After a move, tell them the chat now runs in the cloud and they may need to pick a cloud model for the next message. Never move without the user's yes in the chat.",
			inputSchema: moveToCloudInput,
			execute: async ({ action, ...rest }) => {
				try {
					if (action === "plan") {
						const plan = await input.ports.plan(input.turnId);
						return {
							ok: true,
							...plan,
							note: plan.messagesHaveKeys
								? `${MOVE_REQUESTED_NOTE} Include this line in the plan you show: "${MOVE_KEYS_LINE}"`
								: MOVE_REQUESTED_NOTE,
						};
					}
					if (!rest.planId)
						return { ok: false, error: "A move needs the planId of the plan." };
					const moved = await input.ports.move({
						...rest,
						turnId: input.turnId,
					});
					return {
						ok: true,
						...moved,
						...(moved.stillRunningHere?.length
							? { note: STILL_RUNNING_NOTE }
							: {}),
					};
				} catch (error) {
					return {
						ok: false,
						error:
							error instanceof Error ? error.message : "The move did not work.",
					};
				}
			},
		}),
	};
}

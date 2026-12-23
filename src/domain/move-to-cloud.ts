import { z } from "zod";
import { isPersonsMessage } from "./child-task-activity";
import { findPastedSecrets } from "./pasted-secrets";
import { parseProjectSecretName } from "./project-secret";

/**
 * Move to cloud, driven by the agent in the chat (docs/design/local-first-chats.md,
 * phase 5). The chat keeps its id, its history and its project; only its place
 * changes, and its history reaches the server at that moment, for this chat
 * only. There is no button: the agent plans, asks the user in the chat, and
 * moves after the user's reply.
 */
export const MOVE_TO_CLOUD_TOOL = "move_to_cloud";

const repositoryName = z
	.string()
	.min(1)
	.max(100)
	.regex(/^[A-Za-z0-9._-]+$/, "Letters, digits, dots, dashes, underscores.");

export const moveToCloudInput = z.object({
	action: z.enum(["plan", "move"]),
	/** The plan's id, from the plan the user answered. */
	planId: z.string().min(1).max(100).optional(),
	/** A new private GitHub repository's name (when the folder has none). */
	repositoryName: repositoryName.optional(),
	/** Untracked files the user agreed to send (from the plan's list). */
	includeFiles: z.array(z.string().min(1).max(1024)).max(500).optional(),
	/** Secret names the user agreed to send (from the plan's list). */
	secrets: z.array(z.string().min(1).max(200)).max(200).optional(),
});
export type MoveToCloudInput = z.infer<typeof moveToCloudInput>;

export type MoveRepository =
	| { readonly kind: "project"; readonly name: string }
	| { readonly kind: "new"; readonly suggestedName: string };

/** What a plan found, kept in the runner's memory (never in a file) until the user has answered. */
export type MovePlan = {
	readonly planId: string;
	/** The turn that made the plan: in it, only a reply to the plan it showed counts. */
	readonly turnId: string;
	/** The first item of the plan's turn: the approving message must come after it. */
	readonly startItemId: string | null;
	readonly branch: string;
	readonly head: string;
	readonly repository: MoveRepository;
	/** Untracked files that may go (paths in the repository folder). */
	readonly send: readonly string[];
	readonly skipped: readonly { path: string; reason: string }[];
	/** Names only: values stay in the files until the move reads them. */
	readonly secrets: readonly string[];
	/** Names in the files a project cannot hold (lower case, reserved): never sent. */
	readonly secretsRefused: readonly string[];
	/** Messages of the chat so far, on this computer. */
	readonly historyItems: number;
	/** Some message the person typed holds what looks like a key: it moves with the history, so the approval says so. */
	readonly messagesHaveKeys?: boolean;
};

/** The one line the approval carries when the chat's messages hold what look like keys (the same words in the desktop dialog). */
export const MOVE_KEYS_LINE =
	"Messages contain what look like keys; they move with the history.";

/** Whether a message the person typed holds a key-like string (never the string itself). Tool output is masked already. */
export function messagesHaveKeys(
	items: readonly { readonly kind?: unknown; readonly text?: unknown }[],
): boolean {
	return items.some(
		(item) =>
			item.kind === "userMessage" &&
			typeof item.text === "string" &&
			findPastedSecrets(item.text).length > 0,
	);
}

export type MovePlanView = Omit<MovePlan, "turnId" | "head" | "startItemId">;

/** Why a move is refused for its plan, files or secrets, or null (whose word it is: userApprovalError). */
export function approvalError(
	plan: MovePlan | null,
	request: {
		readonly planId?: string | undefined;
		readonly includeFiles?: readonly string[] | undefined;
		readonly secrets?: readonly string[] | undefined;
	},
): string | null {
	if (!plan) return "Make a plan first (action plan), show it, and ask.";
	if (request.planId !== plan.planId)
		return "That is a different plan from the one waiting. Plan again and ask again.";
	const files = new Set(plan.send);
	for (const file of request.includeFiles ?? [])
		if (!files.has(file)) return `${file} is not in the plan.`;
	const names = new Set(plan.secrets);
	for (const name of request.secrets ?? [])
		if (!names.has(name)) return `${name} is not in the plan.`;
	return null;
}

/**
 * Whether the user approved the move: the newest message the asking turn has
 * read must be the user's own, and come after the plan. That is the message
 * that started the turn, or a later one that joined it while it ran (Send
 * now). In the plan's own turn only a message after the plan was shown counts.
 *
 * `items` is the chat in order, the running turn included. A helper's report,
 * a wake-up, a Super agent, a notice or an agent message never counts,
 * whatever it says: the message must carry the person's mark (`sentBy`). One
 * without a mark (stored before marks existed) does not count either: the
 * user is asked again.
 */
export function userApprovalError(
	items: readonly RecordItem[],
	planStartItemId: string | null,
	currentStartItemId: string | undefined,
	plan: { readonly planId?: string; readonly madeThisTurn?: boolean } = {},
): string | null {
	const cannot =
		"I cannot see the message that started this turn, so the user's answer cannot be checked. Plan again and ask in the chat.";
	if (!currentStartItemId || !planStartItemId) return cannot;
	const current = items.findIndex((item) => item.id === currentStartItemId);
	const planned = items.findIndex((item) => item.id === planStartItemId);
	if (current === -1 || planned === -1) return cannot;
	if (current < planned)
		return "The user's reply must come after the plan. Show the plan, ask, and wait for their reply.";
	let newest = items.length - 1;
	while (newest > current && items[newest]?.kind !== "userMessage") newest--;
	const message = items[newest];
	if (message?.kind === "userMessage" && message.sentBy === "super-agent")
		return "The newest message in this turn was written by the project's Super agent, not by the user, so it is not the user's own approval. Say that, ask the user in the chat, and wait for the user's own message.";
	if (!isPersonsMessage(message))
		return "The newest message in this turn is not the user's own message (another agent, a helper, a wake-up or a queued note does not count). Ask the user in the chat and wait for their reply.";
	if (
		(current === planned || plan.madeThisTurn) &&
		!planShownBefore(items, current, newest, plan.planId)
	)
		return "The user has not answered yet. Show the plan in the chat, ask, and wait for their reply.";
	return null;
}

type RecordItem = {
	readonly id?: unknown;
	readonly kind?: unknown;
	readonly text?: unknown;
	readonly sentBy?: unknown;
	readonly tool?: unknown;
	readonly output?: unknown;
};

/** Whether the turn made this plan and then wrote something to the user, all before the message at `before`. */
function planShownBefore(
	items: readonly RecordItem[],
	from: number,
	before: number,
	planId: string | undefined,
): boolean {
	if (!planId) return false;
	const turn = items.slice(from, before);
	const made = turn.findIndex(
		(item) =>
			item.tool === MOVE_TO_CLOUD_TOOL &&
			typeof item.output === "string" &&
			item.output.includes(planId),
	);
	return (
		made !== -1 &&
		turn
			.slice(made + 1)
			.some(
				(item) =>
					item.kind === "agentMessage" &&
					typeof item.text === "string" &&
					item.text.trim() !== "",
			)
	);
}

/** Variable names, sorted and once each (never their values). */
export function secretNamesOf<T extends { readonly name: string }>(
	variables: readonly T[],
): string[] {
	return [...new Set(variables.map((variable) => variable.name))].sort();
}

/** Names a project can hold as secrets and names it cannot (lower case, reserved), each sorted. */
export function splitSecretNames(names: readonly string[]): {
	accepted: string[];
	refused: string[];
} {
	const accepted: string[] = [];
	const refused: string[] = [];
	for (const name of names) {
		try {
			parseProjectSecretName(name);
			accepted.push(name);
		} catch {
			refused.push(name);
		}
	}
	return { accepted: accepted.sort(), refused: refused.sort() };
}

/** A GitHub repository name made from a folder's name. */
export function newRepositoryName(folder: string): string {
	const slug = folder
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^[-.]+|[-.]+$/g, "")
		.slice(0, 100);
	return slug || "ytimesy-project";
}

export const MOVE_REQUESTED_NOTE =
	"The plan is saved. Tell the user in plain words what will be sent (the branch, the files, the secret names, how many messages go to the server, and that what is said until the move goes too), say the chat keeps its id and history, and ask whether to go ahead. Then stop. Move only after they reply yes in their own message. Even then their computer shows its own confirmation listing exactly what goes; if they decline there, nothing is sent.";

/** Read with a move's result when commands of the chat still run on the computer. */
export const STILL_RUNNING_NOTE =
	"The commands in stillRunningHere go on running on the user's computer until they end or ytimesy quits there; they do not run in the cloud. Tell the user in one line.";

/**
 * What the Cloud option sends into a chat on this computer: the agent plans
 * first (nothing leaves the computer), the person answers, and only then does
 * the agent move it, after the computer's own confirmation.
 */
export const MOVE_ASK_TEXT =
	"Move this chat to the cloud. Show me the plan first: nothing is sent until I say yes.";

/**
 * The same, for a chat whose folder has no GitHub repository: the agent sets
 * git up if the folder has none, proposes a new private repository, and the
 * person and the agent work out the rest in the chat.
 */
export const MOVE_ASK_NO_REPOSITORY_TEXT =
	"Move this chat to the cloud. This folder has no GitHub repository yet: if it needs git, set that up, and propose a new private repository. Show me the plan first: nothing is sent until I say yes.";

/** The one line shown after the Cloud option was chosen. */
export const MOVE_ASKED_TOAST =
	"Asked the agent to move this chat. Review its plan, then say yes.";

/**
 * Whether a finished move_to_cloud call really moved the chat. A plan, a
 * refusal and a failure also finish ("completed"), so the status alone says
 * nothing: the result's `moved` flag does. A cut output (a long result) is
 * read by that flag too.
 */
export function moveCallMovedTheChat(item: {
	readonly kind: string;
	readonly tool?: string;
	readonly status?: string;
	/** A command item's output is null until it has one. */
	readonly output?: string | null;
}): boolean {
	if (
		item.kind !== "dynamicToolCall" ||
		item.tool !== MOVE_TO_CLOUD_TOOL ||
		item.status !== "completed" ||
		!item.output
	)
		return false;
	try {
		let result = JSON.parse(item.output) as {
			type?: unknown;
			value?: unknown;
			ok?: unknown;
			moved?: unknown;
		} | null;
		// A stored result is the tool's own object or the SDK's json wrapper of it.
		if (
			result?.type === "json" &&
			result.value &&
			typeof result.value === "object"
		)
			result = result.value as typeof result;
		return result?.ok !== false && result?.moved === true;
	} catch {
		return (
			/"moved"\s*:\s*true/.test(item.output) &&
			!/"ok"\s*:\s*false/.test(item.output)
		);
	}
}

/** The toast once the agent moved the chat: where it runs now and what is next. */
export function movedToCloudToast(hasCloudModel: boolean) {
	return hasCloudModel
		? "Now running in the cloud. Next message uses a cloud model."
		: "Now running in the cloud. Choose a cloud model to continue.";
}

/**
 * The project a chat that moved to the cloud is in now: the pushed
 * repository's, whose list the server answers with the chat in it. The page
 * still has the computer's project open, and the server refuses a chat named
 * under another project ("Session is not in this project."): its reads and
 * its next message then go nowhere. Null while no list names the chat, or
 * when the open project already does.
 */
export function projectAfterMove(input: {
	readonly chatId: string;
	readonly openProjectId: string | undefined;
	/** The server's lists, by project. */
	readonly lists: readonly {
		readonly projectId: string;
		readonly chatIds: readonly string[];
	}[];
}): string | null {
	const holding = input.lists.filter((list) =>
		list.chatIds.includes(input.chatId),
	);
	if (holding.some((list) => list.projectId === input.openProjectId))
		return null;
	return holding[0]?.projectId ?? null;
}

/**
 * The cloud's copy of a chat that moved ends before what the page shows: the
 * turn that made the move ended on the computer, and its closing message is
 * only there. Such a read must not take that message off the screen.
 */
export function cloudCopyEndsEarlier(
	shownIds: readonly string[],
	cloudIds: readonly string[],
): boolean {
	const last = cloudIds.at(-1);
	if (last === undefined) return shownIds.length > 0;
	const at = shownIds.lastIndexOf(last);
	return at >= 0 && at < shownIds.length - 1;
}

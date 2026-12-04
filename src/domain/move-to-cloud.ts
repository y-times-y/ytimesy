import { z } from "zod";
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

/** What a plan found, kept on the computer until the user has answered. */
export type MovePlan = {
	readonly planId: string;
	/** The turn that made the plan: the move must come in a later one. */
	readonly turnId: string;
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
	/** Items of the chat's history on this computer. */
	readonly historyItems: number;
};

export type MovePlanView = Omit<MovePlan, "turnId" | "head">;

/** Why a move is refused, or null. The user's reply is the approval: a later turn. */
export function approvalError(
	plan: MovePlan | null,
	request: {
		readonly planId?: string | undefined;
		readonly turnId: string;
		readonly includeFiles?: readonly string[] | undefined;
		readonly secrets?: readonly string[] | undefined;
	},
): string | null {
	if (!plan) return "Make a plan first (action plan), show it, and ask.";
	if (request.planId !== plan.planId)
		return "That is a different plan from the one waiting. Plan again and ask again.";
	if (request.turnId === plan.turnId)
		return "The user has not answered yet. Show the plan in the chat, ask, and move in a later turn.";
	const files = new Set(plan.send);
	for (const file of request.includeFiles ?? [])
		if (!files.has(file)) return `${file} is not in the plan.`;
	const names = new Set(plan.secrets);
	for (const name of request.secrets ?? [])
		if (!names.has(name)) return `${name} is not in the plan.`;
	return null;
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
	"The plan is saved. Tell the user in plain words what will be sent (the branch, the files, the secret names, how many messages go to the server), say the chat keeps its id and history, and ask whether to go ahead. Then stop. Move only after they reply yes.";
